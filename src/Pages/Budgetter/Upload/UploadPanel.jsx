import { useId, useState } from "react";
import { useApi } from "../session";
import { CATEGORIES } from "../categories";
import { fmtMoneyExact } from "../format";
import { activeMembers, memberLabel } from "../members";
import { MAPPING_FIELDS } from "../parsers";
import ConfirmButton from "../ConfirmButton";
import Dropdown from "../Dropdown";
import useImportQueue from "./useImportQueue";
import { HOW_TEXT, KINDS } from "./match";
import { finalRows, hasNew, rowsToLookAt, verdict } from "./queue";
import "./UploadPanel.css";

/*
 * The Upload tab: a place to drop statements that never goes away, the list of
 * files being worked on under it, and one Import button for all of them.
 * useImportQueue.js does the work; queue.js and match.js hold the rules.
 */

const shortDate = (iso, year) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(year ? { year: "numeric" } : {}),
    timeZone: "UTC",
  });

const signed = (cents) => (cents < 0 ? `+${fmtMoneyExact(-cents)}` : fmtMoneyExact(cents));

const DropZone = ({ onFiles, small }) => {
  const [over, setOver] = useState(false);
  const id = useId();
  return (
    <label
      htmlFor={id}
      className={`up-drop ${over ? "is-over" : ""} ${small ? "is-small" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        onFiles(e.dataTransfer.files);
      }}
    >
      <input
        id={id}
        type="file"
        multiple
        accept=".pdf,.csv,.txt,application/pdf,text/csv"
        onChange={(e) => {
          onFiles(e.target.files);
          e.target.value = ""; // so the same file can be picked again
        }}
      />
      <strong>Drop statements here, or tap to choose</strong>
      <span>As many as you like, PDF or CSV. Each finds its own account.</span>
    </label>
  );
};

/** Rows with their category and whether they count, both changeable. */
const RowTable = ({ rows, onEdit }) => (
  <ul className="up-rows">
    {rows.map((r) => (
      <li key={r.index} className={r.leftOut || r.countPct === 0 ? "is-off" : ""}>
        <span className="up-row-date">{shortDate(r.postedDate)}</span>
        <span className="up-row-name">
          {r.merchantClean}
          {(r.claude?.why || r.lookalike || r.reason) && (
            <small>
              {r.lookalike
                ? `Looks like ${r.lookalike.merchant} on ${shortDate(r.lookalike.date)}, already saved`
                : r.claude?.why
                  ? `Claude: ${r.claude.why}`
                  : r.reason}
            </small>
          )}
        </span>
        <span className="up-row-amount">{signed(r.amountCents)}</span>
        <Dropdown
          ariaLabel={`Category for ${r.merchantClean}`}
          value={r.category}
          onChange={(category) => onEdit(r.index, { category })}
          options={[
            { value: "uncategorized", label: "No category", disabled: true },
            ...CATEGORIES.map((c) => ({ value: c, label: c })),
          ]}
        />
        <Dropdown
          ariaLabel={`Does ${r.merchantClean} count`}
          value={r.leftOut ? "out" : String(r.countPct)}
          onChange={(v) => onEdit(r.index, v === "out" ? { leftOut: true } : { leftOut: false, countPct: Number(v) })}
          options={[
            { value: "100", label: r.amountCents < 0 ? "Money in" : "Counts" },
            ...(r.amountCents < 0 && r.countPct !== 50 ? [] : [{ value: "50", label: "Half counts" }]),
            { value: "0", label: "Doesn't count" },
            { value: "out", label: "Leave out" },
          ]}
        />
      </li>
    ))}
  </ul>
);

const ColumnPicker = ({ item, onDone }) => {
  const [mapping, setMapping] = useState(item.mapping);
  const [flipSign, setFlipSign] = useState(item.flipSign);
  const { headerRow, rows } = item.table;
  const width = Math.max(...rows.slice(0, 5).map((r) => r.length), headerRow?.length || 0);
  const columns = Array.from({ length: width }, (_, i) => ({
    value: String(i),
    label: headerRow?.[i] || `Column ${i + 1}: ${String(rows[0][i] ?? "").slice(0, 24)}`,
  }));
  const complete =
    mapping.date != null &&
    mapping.description != null &&
    (mapping.amount != null || mapping.debit != null || mapping.credit != null);
  return (
    <div className="up-columns">
      <p>This file's columns aren't labelled. Which is which?</p>
      <div className="bud-fields">
        {MAPPING_FIELDS.map((f) => (
          <div className="bud-field" key={f.key}>
            <span>{f.label}</span>
            <Dropdown
              ariaLabel={f.label}
              value={mapping[f.key] == null ? "" : String(mapping[f.key])}
              onChange={(v) => setMapping((m) => ({ ...m, [f.key]: v === "" ? null : Number(v) }))}
              options={[{ value: "", label: "Not in this file" }, ...columns]}
            />
          </div>
        ))}
      </div>
      <label className="bud-check">
        <input type="checkbox" checked={flipSign} onChange={(e) => setFlipSign(e.target.checked)} />
        Purchases are shown as negative
      </label>
      <button type="button" className="bud-btn" disabled={!complete} onClick={() => onDone(mapping, flipSign)}>
        Continue
      </button>
    </div>
  );
};

/** Name, type and owner of an account that will be added with the import. */
const NewAccount = ({ draft, members, youUserId, onEdit }) => (
  <div className="bud-fields">
    <label className="bud-field">
      <span>New account's name</span>
      <input className="bud-input" value={draft.label} maxLength={60} onChange={(e) => onEdit({ label: e.target.value })} />
    </label>
    <div className="bud-field">
      <span>Type</span>
      <Dropdown ariaLabel="Account type" value={draft.kind} onChange={(kind) => onEdit({ kind })} options={KINDS} />
    </div>
    {members.length > 1 && (
      <div className="bud-field">
        <span>Whose</span>
        <Dropdown
          ariaLabel="Whose account"
          value={draft.shared ? "joint" : draft.member_user_id || youUserId}
          onChange={(v) => onEdit(v === "joint" ? { shared: true } : { shared: false, member_user_id: v })}
          options={[
            ...members.map((m) => ({ value: m.userId, label: memberLabel(m, youUserId) })),
            { value: "joint", label: "Joint" },
          ]}
        />
      </div>
    )}
  </div>
);

const Item = ({ item, queue, members, youUserId }) => {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const detailsId = useId();
  const { statement, preview, review } = item;
  const draft = queue.drafts.find((d) => d.id === item.accountId);
  const state = verdict(item);
  const waiting = item.status === "ready";
  const failedChecks = (statement?.checks || []).filter((c) => !c.ok);
  const lookAt = waiting && preview ? rowsToLookAt(item) : [];
  const accountName = (id) => queue.accounts?.find((a) => a.id === id)?.label;
  const wrongAccount = waiting && item.how !== "you" && review?.account.verdict === "wrong";
  const copyOf = waiting && !item.sure ? preview?.copyOf : null;
  const canOpen = waiting && preview && hasNew(item);

  return (
    <li className={`up-item is-${state.tone}`}>
      <div className="up-item-head">
        <div className="up-item-main">
          {item.accountId && statement && item.status !== "twin" ? (
            waiting ? (
              <Dropdown
                className="up-account"
                ariaLabel={`Account for ${item.name}`}
                value={item.accountId}
                disabled={queue.importing}
                onChange={(v) => queue.chooseAccount(item.id, v)}
                options={[
                  ...(queue.accounts || []).map((a) => ({ value: a.id, label: a.label })),
                  ...queue.drafts.map((d) => ({ value: d.id, label: `New: ${d.label}` })),
                ]}
              />
            ) : (
              <strong>{accountName(item.accountId) || draft?.label}</strong>
            )
          ) : waiting ? (
            <Dropdown
              className="up-account"
              ariaLabel={`Account for ${item.name}`}
              value=""
              onChange={(v) => queue.chooseAccount(item.id, v)}
              options={[
                { value: "", label: "Which account?", disabled: true },
                ...(queue.accounts || []).map((a) => ({ value: a.id, label: a.label })),
              ]}
            />
          ) : (
            <strong className="up-file">{item.name}</strong>
          )}
          <p className="up-meta">
            {statement && item.status !== "twin" ? (
              <>
                {shortDate(statement.start)} to {shortDate(statement.end, true)}
                {preview &&
                  item.status !== "saved" &&
                  ` · ${preview.newCount} new${preview.duplicateCount ? `, ${preview.duplicateCount} already in` : ""}`}
                {waiting && item.how && ` · ${HOW_TEXT[item.how]}`}
              </>
            ) : item.status === "twin" ? (
              item.error
            ) : null}
          </p>
        </div>

        <span className="up-state" role="status">
          <i aria-hidden="true" />
          {state.text}
        </span>

        <div className="up-item-actions">
          {canOpen && (
            <button
              type="button"
              className="bud-btn"
              aria-expanded={open}
              aria-controls={detailsId}
              onClick={() => setOpen(!open)}
            >
              {open ? "Close" : "Review"}
            </button>
          )}
          {item.status === "saved" ? (
            <button type="button" className="bud-btn" onClick={() => queue.undo(item.id)}>
              Undo
            </button>
          ) : (
            item.status !== "saving" && (
              <button
                type="button"
                className="bud-btn bud-btn--icon"
                aria-label={`Remove ${item.name}`}
                onClick={() => queue.remove(item.id)}
              >
                ×
              </button>
            )
          )}
        </div>
      </div>

      {item.error && item.status !== "twin" && <p className="bud-error">{item.error}</p>}

      {item.status === "columns" && (
        <ColumnPicker item={item} onDone={(mapping, flip) => queue.setColumns(item.id, mapping, flip)} />
      )}

      {copyOf && (
        <div className="up-ask">
          <p>
            {copyOf.rows} of these {preview.newCount} rows are already saved in {copyOf.account}. Saved here too,
            they would count twice. If {copyOf.account} is the wrong place, remove that import below.
          </p>
          <button type="button" className="bud-btn" onClick={() => queue.keepAccount(item.id)}>
            It's fine, keep both
          </button>
        </div>
      )}

      {!copyOf && wrongAccount && (
        <div className="up-ask">
          <p>
            {review.account.why || "This doesn't look like it belongs to that account."}
          </p>
          {review.account.suggestedId && (
            <button
              type="button"
              className="bud-btn bud-btn--main"
              onClick={() => queue.chooseAccount(item.id, review.account.suggestedId)}
            >
              Use {accountName(review.account.suggestedId)}
            </button>
          )}
          <button type="button" className="bud-btn" onClick={() => queue.keepAccount(item.id)}>
            Keep it here
          </button>
        </div>
      )}

      {canOpen && !open && review?.summary && <p className="up-note">{review.summary}</p>}

      {canOpen && open && (
        <div className="up-details" id={detailsId}>
          {draft && (
            <NewAccount
              draft={draft}
              members={members}
              youUserId={youUserId}
              onEdit={(changes) => queue.editDraft(draft.id, changes)}
            />
          )}
          {(failedChecks.length > 0 || review?.problems.length > 0 || item.check === "failed") && (
            <ul className="up-problems">
              {failedChecks.map((c) => (
                <li key={c.label}>
                  The statement's printed “{c.label}” doesn't match the rows that were read.
                </li>
              ))}
              {review?.problems.map((p) => (
                <li key={p.text}>{p.text}</li>
              ))}
              {item.check === "failed" && <li>{item.checkError}</li>}
            </ul>
          )}
          {!all && lookAt.length > 0 && (
            <RowTable rows={lookAt} onEdit={(index, changes) => queue.editRow(item.id, index, changes)} />
          )}
          {!all && lookAt.length === 0 && <p className="up-note">Nothing stands out.</p>}
          {all && (
            <RowTable rows={finalRows(item)} onEdit={(index, changes) => queue.editRow(item.id, index, changes)} />
          )}
          {(all || lookAt.length < preview.rows.length) && (
            <button type="button" className="bud-btn" onClick={() => setAll(!all)}>
              {all ? "Show only what stands out" : `Show all ${preview.rows.length} rows`}
            </button>
          )}
        </div>
      )}
    </li>
  );
};

/** One account and, opened, the files that were imported into it. */
const AccountOnFile = ({ account, imports, onRemove }) => {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState("");
  const listId = useId();
  const remove = async (i) => {
    setBusy(i.id);
    setError(await onRemove(i.id));
    setBusy(null);
  };
  return (
    <li>
      <button
        type="button"
        className="up-onfile-head"
        aria-expanded={open}
        aria-controls={listId}
        disabled={!imports.length}
        onClick={() => setOpen(!open)}
      >
        <strong>{account.label}</strong>
        <span>
          {account.last_date
            ? `${shortDate(account.first_date, true)} to ${shortDate(account.last_date, true)}`
            : "nothing yet"}
        </span>
      </button>
      {open && (
        <ul id={listId} className="up-imports">
          {imports.map((i) => (
            <li key={i.id}>
              <span className="up-file">{i.filename || "Import"}</span>
              <span className="up-meta">
                {shortDate(i.first_date)} to {shortDate(i.last_date, true)}, {i.rows} rows
              </span>
              <ConfirmButton
                question={`Take ${i.filename || "this import"} back out of ${account.label}? Its ${i.rows} transactions are deleted.`}
                yes="Remove"
                disabled={busy !== null}
                onConfirm={() => remove(i)}
              >
                {busy === i.id ? "Removing…" : "Remove"}
              </ConfirmButton>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="bud-error">{error}</p>}
    </li>
  );
};

/** What's saved so far: a missing month is easy to spot, a wrong import can go. */
const OnFile = ({ accounts, imports, onRemove }) => (
  <section className="up-onfile" aria-label="Statements so far">
    <h2 className="bud-h2">So far</h2>
    <ul>
      {accounts.map((a) => (
        <AccountOnFile
          key={a.id}
          account={a}
          imports={imports.filter((i) => i.account_id === a.id)}
          onRemove={onRemove}
        />
      ))}
    </ul>
  </section>
);

const UploadPanel = ({ members, youUserId, onChanged }) => {
  const api = useApi();
  const queue = useImportQueue({ api, members, youUserId, onChanged });
  const people = activeMembers(members || []);
  const { items, ready, importing, working } = queue;

  return (
    <div className="bud-panel">
      <DropZone onFiles={queue.add} small={items.length > 0} />

      {items.length > 0 && (
        <ul className="up-list" aria-label="Files">
          {items.map((item) => (
            <Item key={item.id} item={item} queue={queue} members={people} youUserId={youUserId} />
          ))}
        </ul>
      )}

      {(ready > 0 || importing) && (
        <div className="up-bar">
          <button
            type="button"
            className="bud-btn bud-btn--main bud-btn--big"
            disabled={importing || ready === 0}
            onClick={queue.importAll}
          >
            {importing ? "Importing…" : `Import ${ready === 1 ? "1 statement" : `${ready} statements`}`}
          </button>
          {working && !importing && <span className="up-note">The others are still being checked.</span>}
        </div>
      )}

      {queue.accounts?.length > 0 && (
        <OnFile accounts={queue.accounts} imports={queue.imports} onRemove={queue.removeImport} />
      )}
    </div>
  );
};

export default UploadPanel;
