import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { applyMapping, parseCsvFile } from "../parsers";
import { parseStatementPdf } from "../pdf-parsers";
import { failureText } from "../session";
import { matchAccount } from "./match";
import {
  canImport,
  commitBody,
  fingerprint,
  hasNew,
  obviousMapping,
  safeLines,
  statementFromCsv,
  toReview,
  toStatement,
} from "./queue";

/*
 * The import list: files go in, each finds its account, is checked, and waits
 * for one "Import". Every file moves on its own, so a slow one never holds up
 * the rest:
 *
 *   reading → (columns) → ready → saving → saved
 *           ↘ error                ↘ ready again, with the reason
 *           ↘ twin (the same statement is already in the list)
 *
 * `check` runs beside "ready": Claude looking the rows over. The file itself
 * never leaves the browser. Rows do; and only for a bank layout we can't read
 * ourselves, its text lines with numbers masked and addresses dropped.
 *
 * The list lives in a ref as well as in state, because several files are being
 * worked on at once and each step has to see what the others just did.
 */

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_ROWS = 2000; // the server's own cap

/** Run at most `size` jobs at a time. */
function lane(size) {
  let busy = 0;
  const waiting = [];
  const next = () => {
    if (busy >= size || !waiting.length) return;
    busy += 1;
    const { job, done } = waiting.shift();
    job().then(done, done).then(() => {
      busy -= 1;
      next();
    });
  };
  return (job) =>
    new Promise((done) => {
      waiting.push({ job, done });
      next();
    });
}

let nextId = 1;

export default function useImportQueue({ api, members, youUserId, onChanged }) {
  const [accounts, setAccounts] = useState(null); // null until loaded
  const [imports, setImports] = useState([]); // what was imported before
  const [items, setItems] = useState([]);
  const [drafts, setDrafts] = useState([]);
  const [importing, setImporting] = useState(false);
  const live = useRef({ items: [], drafts: [], accounts: [] });
  const people = useRef({ members: [], youUserId });
  people.current = { members: members || [], youUserId };
  const lanes = useRef(null);
  if (!lanes.current) lanes.current = { read: lane(3), check: lane(3) };

  const setList = useCallback((change) => {
    live.current.items = change(live.current.items);
    setItems(live.current.items);
  }, []);
  const patch = useCallback(
    (id, changes) => setList((list) => list.map((i) => (i.id === id ? { ...i, ...changes } : i))),
    [setList]
  );
  const get = (id) => live.current.items.find((i) => i.id === id);
  const putDrafts = useCallback((next) => {
    live.current.drafts = next;
    setDrafts(next);
  }, []);

  const loadAccounts = useCallback(async () => {
    const [reply, past] = await Promise.all([api("/api/budget/accounts"), api("/api/budget/upload")]);
    if (past.res.ok && past.data?.imports) setImports(past.data.imports);
    if (reply.res.ok && reply.data?.accounts) {
      live.current.accounts = reply.data.accounts;
      setAccounts(reply.data.accounts);
    } else {
      setAccounts((prev) => prev || []);
    }
  }, [api]);
  const loading = useRef(null);
  useEffect(() => {
    loading.current = loadAccounts();
  }, [loadAccounts]);

  const accountFor = (id) =>
    [...live.current.accounts, ...live.current.drafts].find((a) => a.id === id) || null;

  // ----- looking at the rows, then Claude -----

  const check = useCallback(
    async (id, run) => {
      await lanes.current.check(async () => {
        const item = get(id);
        if (!item || item.run !== run) return;
        const account = accountFor(item.accountId);
        const { bank, kind, holder, start, end, checks, rows } = item.statement;
        const reply = await api("/api/budget/check", {
          method: "POST",
          body: JSON.stringify({
            ...(account?.isDraft
              ? { newAccount: { kind: account.kind, label: account.label } }
              : { accountId: item.accountId }),
            rows,
            statement: { bank, kind, holder, start, end, checks },
          }),
        });
        if (get(id)?.run !== run) return; // the account was changed meanwhile
        if (reply.res.ok && reply.data?.ok) {
          patch(id, { check: "done", review: toReview(reply.data.review) });
        } else {
          patch(id, { check: "failed", checkError: failureText(reply, "Claude couldn't check this one.") });
        }
      });
    },
    [api, patch]
  );

  const look = useCallback(
    async (id) => {
      const item = get(id);
      if (!item?.accountId) return;
      const run = (item.run || 0) + 1;
      patch(id, { run, sure: false, status: "ready", preview: null, review: null, check: "idle", edits: {}, error: "" });
      const account = accountFor(item.accountId);
      const reply = await api("/api/budget/upload", {
        method: "POST",
        body: JSON.stringify({
          ...(account?.isDraft
            ? { newAccount: { kind: account.kind } }
            : { accountId: item.accountId }),
          commit: false,
          rows: item.statement.rows,
        }),
      });
      if (get(id)?.run !== run) return;
      if (!reply.res.ok || !reply.data?.ok) {
        patch(id, { status: "error", error: failureText(reply, "Couldn't check that file against what's saved.") });
        return;
      }
      const preview = reply.data;
      patch(id, { preview, check: preview.newCount ? "running" : "idle" });
      if (preview.newCount) await check(id, run);
    },
    [api, check, patch]
  );

  /** Give a freshly read statement its account, then look at its rows. */
  const place = useCallback(
    async (id, statement) => {
      await loading.current;
      if (!get(id)) return;
      if (statement.rows.length > MAX_ROWS) {
        patch(id, { status: "error", error: `That's more than ${MAX_ROWS} rows. Split it into smaller files.` });
        return;
      }
      const print = fingerprint(statement);
      const twin = live.current.items.find((i) => i.id !== id && i.print === print && i.status !== "error");
      if (twin) {
        patch(id, { status: "twin", statement, print, error: `The same statement as ${twin.name}.` });
        return;
      }

      // Numbers other files in this batch have already settled on.
      const claimed = new Map();
      for (const other of live.current.items) {
        if (other.id !== id && other.accountId && other.statement?.last4 && other.status !== "twin") {
          claimed.set(other.accountId, other.statement.last4);
        }
      }
      const found = matchAccount(statement, [...live.current.accounts, ...live.current.drafts], {
        ...people.current,
        claimed,
      });
      if (found.draft && !live.current.drafts.some((d) => d.id === found.draft.id)) {
        putDrafts([...live.current.drafts, found.draft]);
      }
      patch(id, {
        statement,
        print,
        how: found.how,
        accountId: found.accountId || found.draft?.id || null,
        status: "ready",
      });
      await look(id);
    },
    [look, patch, putDrafts]
  );

  // ----- reading files -----

  const readPdf = useCallback(
    async (id, file) => {
      let lines;
      try {
        const { extractPdfLines } = await import("../pdf-extract");
        lines = await extractPdfLines(new Uint8Array(await file.arrayBuffer()));
      } catch {
        throw new Error("That PDF won't open. If it has a password, save a copy without one.");
      }
      const parsed = parseStatementPdf(lines);
      if (parsed.ok) return toStatement(parsed, "reader");
      if (parsed.final) throw new Error(parsed.error);

      patch(id, { note: "New layout, Claude is reading it…" });
      const reply = await api("/api/budget/read", {
        method: "POST",
        body: JSON.stringify({ lines: safeLines(lines) }),
      });
      if (!reply.res.ok || !reply.data?.statement) throw new Error(failureText(reply, parsed.error));
      return toStatement(reply.data.statement, "claude");
    },
    [api, patch]
  );

  const read = useCallback(
    async (id) => {
      const { file } = get(id) || {};
      if (!file) return;
      try {
        if (file.size > MAX_BYTES) throw new Error("That file is too big to be a statement.");
        if (/\.pdf$/i.test(file.name) || file.type === "application/pdf") {
          await place(id, await readPdf(id, file));
          return;
        }
        if (!/\.(csv|txt)$/i.test(file.name) && file.type !== "text/csv") {
          throw new Error("Only PDF and CSV statements can be read.");
        }
        const table = parseCsvFile(await file.text());
        if (!table.rows.length) throw new Error("There are no rows in that file.");
        const obvious = obviousMapping(table);
        if (!obvious) {
          patch(id, { status: "columns", table, mapping: { ...table.guess }, flipSign: false });
          return;
        }
        const { rows } = applyMapping(table.rows, obvious.mapping, obvious);
        if (!rows.length) throw new Error("None of the rows in that file have a date and an amount.");
        await place(id, statementFromCsv(rows, file.name));
      } catch (err) {
        patch(id, { status: "error", error: err.message });
      }
    },
    [patch, place, readPdf]
  );

  // ----- what the list offers -----

  const add = useCallback(
    (files) => {
      const fresh = [...files].map((file) => ({ id: nextId++, name: file.name, file, status: "reading", edits: {} }));
      if (!fresh.length) return;
      // Finished files make room by themselves; there's nothing to press.
      setList((list) => [...list.filter((i) => i.status !== "saved" && i.status !== "twin"), ...fresh]);
      for (const item of fresh) lanes.current.read(() => read(item.id));
    },
    [read, setList]
  );

  const remove = useCallback((id) => setList((list) => list.filter((i) => i.id !== id)), [setList]);

  const setColumns = useCallback(
    async (id, mapping, flipSign) => {
      const item = get(id);
      const { rows } = applyMapping(item.table.rows, mapping, { flipSign });
      if (!rows.length) {
        patch(id, { error: "No row has a date and an amount with those columns." });
        return;
      }
      patch(id, { status: "reading", error: "" });
      await place(id, statementFromCsv(rows, item.name));
    },
    [patch, place]
  );

  const chooseAccount = useCallback(
    async (id, accountId) => {
      patch(id, { accountId, how: "you" });
      await look(id);
    },
    [look, patch]
  );

  /** The account was doubted and the person knows better. */
  const keepAccount = useCallback((id) => patch(id, { how: "you", sure: true }), [patch]);

  const editDraft = useCallback(
    (draftId, changes) => {
      const before = live.current.drafts.find((d) => d.id === draftId);
      putDrafts(live.current.drafts.map((d) => (d.id === draftId ? { ...d, ...changes } : d)));
      // Which rows count depends on the type, so those files start over.
      if (changes.kind && changes.kind !== before?.kind) {
        for (const i of live.current.items) if (i.accountId === draftId && i.status === "ready") look(i.id);
      }
    },
    [look, putDrafts]
  );

  const editRow = useCallback(
    (id, index, changes) => {
      const item = get(id);
      patch(id, { edits: { ...item.edits, [index]: { ...item.edits[index], ...changes } } });
    },
    [patch]
  );

  /** Save everything that's ready. New accounts are added first, once each. */
  const importAll = useCallback(async () => {
    setImporting(true);
    const made = new Map(); // draft id → real account
    let savedAny = false;
    for (const { id } of live.current.items.filter(canImport)) {
      const item = get(id);
      patch(id, { status: "saving", error: "" });
      let account = accountFor(item.accountId);
      let reply;
      if (account?.isDraft) {
        if (!made.has(account.id)) {
          const { bank, kind, label, last4, shared, member_user_id: memberUserId } = account;
          reply = await api("/api/budget/accounts", {
            method: "POST",
            body: JSON.stringify({ bank, kind, label, last4: last4 || "", shared, memberUserId }),
          });
          if (!reply.res.ok || !reply.data?.account) {
            patch(id, { status: "ready", error: failureText(reply, "Couldn't add that account.") });
            continue;
          }
          made.set(account.id, reply.data.account);
        }
        account = made.get(account.id);
      }
      reply = await api("/api/budget/upload", {
        method: "POST",
        body: JSON.stringify(commitBody(item, account.id)),
      });
      if (reply.res.ok && reply.data?.ok) {
        savedAny = true;
        patch(id, { status: "saved", accountId: account.id, result: reply.data, file: null });
      } else {
        patch(id, { status: "ready", error: failureText(reply, "Couldn't save that one.") });
      }
    }
    // Files still waiting on an account that now exists follow it there.
    setList((list) => list.map((i) => (made.has(i.accountId) ? { ...i, accountId: made.get(i.accountId).id } : i)));
    live.current.accounts = [...live.current.accounts, ...made.values()];
    putDrafts(live.current.drafts.filter((d) => !made.has(d.id)));
    await loadAccounts();
    setImporting(false);
    if (savedAny || made.size) onChanged?.();
  }, [api, loadAccounts, onChanged, patch, putDrafts, setList]);

  const undo = useCallback(
    async (id) => {
      const item = get(id);
      const reply = await api(`/api/budget/upload?batchId=${item.result.batchId}`, { method: "DELETE" });
      if (reply.res.ok || reply.res.status === 404) {
        remove(id);
        await loadAccounts();
        onChanged?.();
      } else {
        patch(id, { error: failureText(reply, "Couldn't undo that.") });
      }
    },
    [api, loadAccounts, onChanged, patch, remove]
  );

  /** Take back an import from before. Resolves to an error text, or "". */
  const removeImport = useCallback(
    async (batchId) => {
      const reply = await api(`/api/budget/upload?batchId=${batchId}`, { method: "DELETE" });
      if (!reply.res.ok && reply.res.status !== 404) return failureText(reply, "Couldn't remove that import.");
      await loadAccounts();
      onChanged?.();
      return "";
    },
    [api, loadAccounts, onChanged]
  );

  const ready = useMemo(() => items.filter(canImport).length, [items]);
  const working = items.some(
    (i) => i.status === "reading" || (i.status === "ready" && hasNew(i) && i.check === "running")
  );

  return {
    accounts,
    imports,
    drafts,
    items,
    ready,
    working,
    importing,
    add,
    remove,
    setColumns,
    chooseAccount,
    keepAccount,
    editDraft,
    editRow,
    importAll,
    undo,
    removeImport,
  };
}
