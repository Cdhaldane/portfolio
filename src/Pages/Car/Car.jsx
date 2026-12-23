import { useEffect, useRef, useState } from "react";
import { Helmet } from "react-helmet-async";
import { useSearchParams } from "react-router-dom";
import { Garage } from "./garage.mjs";
import CarTab from "./parts/CarTab";
import Job, { isJob, isService } from "./parts/Job";
import LiveTab from "./parts/LiveTab";
import ScanTab from "./parts/ScanTab";
import ServiceTab from "./parts/ServiceTab";
import ToolsTab from "./parts/ToolsTab";
import { GarageContext, Node, useGarageState, useRunning } from "./parts/bits";

import "./Car.css";

/*
 * TwoBay (/car): fault codes, live values and guided tests for two cars, a 2017
 * Golf R and a 2009 Cayenne S, over a Bluetooth LE OBD adapter.
 *
 * Runs in Chrome through Web Bluetooth, so there is nothing to install. Hidden
 * the way /geo is: unlinked, noindexed, and no sign-in. It keeps everything in
 * the browser and uploads nothing.
 *
 * By itself it only reads. Whatever changes the car, from clearing codes to
 * coding, starts with a confirmation, and core/guard.mjs lets through only the
 * requests that belong to it, at the last step before the adapter.
 *
 *   core/   protocols, cars and verdicts: plain modules, tested in Node
 *   link/   the Bluetooth adapter, and a simulated one with a simulated car
 *   garage  the engine: the connection, and the one thing running over it
 *   parts/  the screens, which only draw the engine's state
 */

const TABS = [
  { id: "car", name: "Car", View: CarTab, icon: "M4 15v-3l2.2-5A2 2 0 018 6h8a2 2 0 011.8 1L20 12v3M4 15h16v3h-3v-1.5H7V18H4zM7 12h10" },
  { id: "scan", name: "Scan", View: ScanTab, icon: "M4 12h16M8 12V7M13 12v5M18 12V8M8 5v.01M13 19v.01M18 6v.01" },
  { id: "live", name: "Live", View: LiveTab, icon: "M4 17a8 8 0 1116 0M12 17l4-6" },
  {
    id: "service",
    name: "Service",
    View: ServiceTab,
    icon: "M14.5 6.5a4 4 0 015-1.2l-2.7 2.7.6 1.9 1.9.6L22 7.8a4 4 0 01-5.4 4.6L9 20a2.1 2.1 0 01-3-3l7.6-7.6a4 4 0 01.9-2.9z",
  },
  { id: "tools", name: "Tools", View: ToolsTab, icon: "M5 7l4 4-4 4M12 16h7" },
];

/** The ground of each car's cluster, for the browser's own bar. The same as in Car.css. */
const GROUND = { golf: "#0a1230", cayenne: "#19100b" };

/** What the strip above the tabs says about something running elsewhere, and where it leads. */
const RUNNING = {
  watch: ["Watching for dropouts", { job: "watch" }],
  charge: ["Measuring the charging voltage", { job: "charge" }],
  trims: ["Measuring the fuel trims", { job: "trims" }],
  thermostat: ["Logging the coolant", { job: "thermostat" }],
  handle: ["Testing the door handle", { job: "handle" }],
  scan: ["Scanning", { tab: "scan" }],
  brakes: ["Reading wheel speeds", { job: "brakes" }],
  engine: ["Logging boost and knock", { job: "engine" }],
  explore: ["Exploring a module", { tab: "tools" }],
  live: ["Recording live values", { tab: "live" }],
  tools: ["A tool is working", { tab: "tools" }],
  coding: ["Working on a coding", { job: "coding" }],
  adapt: ["Working on an adaptation", { job: "adapt" }],
  reminder: ["Working on the service reminder", { job: "reminder" }],
  battery: ["Working on the battery record", { job: "battery" }],
  padsOpen: ["Winding the parking brake back", { job: "pads" }],
  padsClose: ["Winding the parking brake out", { job: "pads" }],
  steering: ["Teaching the steering angle", { job: "steering" }],
  throttle: ["Teaching the throttle", { job: "throttle" }],
  outputs: ["Testing outputs", { job: "outputs" }],
  basic: ["A basic setting is running", { job: "basic" }],
  emissions: ["Reading the self-tests", { job: "emissions" }],
};

const Status = () => {
  const car = useGarageState("car");
  const conn = useGarageState("conn");
  const volts = useGarageState("volts");
  const busy = conn.state === "connecting";
  const text = conn.state === "on" ? (conn.simulated ? "Simulator" : conn.ignition ? "Connected" : "Ignition off") : busy ? "Connecting" : "Not connected";
  const node = conn.state === "on" ? (conn.ignition ? "good" : "warn") : conn.state === "failed" ? "bad" : busy ? "busy" : "waiting";
  return (
    <header className="tb-top">
      <strong>{car.name}</strong>
      <span>
        <Node key={node} state={node} />
        {text}
      </span>
      {volts !== null && <b className="tb-mono">{volts.toFixed(1)} V</b>}
    </header>
  );
};

const Toast = () => {
  const toast = useGarageState("toast");
  const [shown, setShown] = useState(null);
  useEffect(() => {
    if (!toast) return undefined;
    setShown(toast);
    const id = setTimeout(() => setShown(null), 4500);
    return () => clearTimeout(id);
  }, [toast]);
  return (
    <div className="tb-toasts" role="status">
      {shown && (
        <p key={shown.id} className="tb-toast">
          {shown.text}
        </p>
      )}
    </div>
  );
};

const Shell = () => {
  const [params, setParams] = useSearchParams();
  const car = useGarageState("car");
  const running = useRunning();
  const scroller = useRef(null);

  const wanted = params.get("job");
  const job = wanted && isJob(car, wanted) ? wanted : null;
  const tab = TABS.find((t) => t.id === params.get("tab")) || TABS[0];
  const place = job || tab.id;
  // A test opens as a new step in the history, so the phone's back button leaves it.
  const go = (to) => setParams(to, { replace: !to.job });

  // A tab further right comes in from the right, and so does a job, which lies behind its tab.
  const depth = job ? TABS.length : TABS.indexOf(tab);
  const [trail, setTrail] = useState({ place, depth, way: 0 });
  if (trail.place !== place) setTrail({ place, depth, way: Math.sign(depth - trail.depth) });
  const home = !job ? tab.id : isService(car, job) ? "service" : "car";

  useEffect(() => {
    scroller.current?.scrollTo?.(0, 0);
  }, [place]);

  const [what, where] = running ? RUNNING[running] : [];
  const elsewhere = running && (where.job || where.tab) !== place && !(running === "scan" && job === "brakes");

  return (
    <div className="tb" data-car={car.id}>
      <Helmet>
        <meta name="theme-color" content={GROUND[car.id]} />
      </Helmet>
      <Status />
      <main className="tb-scroll" ref={scroller}>
        <div className="tb-view" key={place} style={{ "--way": trail.way }}>
          {job ? <Job job={job} onBack={() => go(isService(car, job) ? { tab: "service" } : {})} /> : <tab.View onJob={(id) => go({ job: id })} onTab={(id) => go({ tab: id })} />}
        </div>
      </main>
      <Toast />
      <div className="tb-bottom">
        {elsewhere && (
          <button type="button" className="tb-running" onClick={() => go(where)}>
            <i aria-hidden="true" />
            {what}
            <span>Open</span>
          </button>
        )}
        <nav aria-label="TwoBay" style={{ "--at": TABS.findIndex((t) => t.id === home) }}>
          <i className={job ? "is-deep" : ""} aria-hidden="true" />
          {TABS.map((t) => (
            <button key={t.id} type="button" aria-current={!job && t.id === tab.id ? "page" : undefined} onClick={() => go(t.id === "car" ? {} : { tab: t.id })}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d={t.icon} />
              </svg>
              {t.name}
            </button>
          ))}
        </nav>
      </div>
    </div>
  );
};

const Car = () => {
  const [garage] = useState(() => new Garage());

  useEffect(() => {
    // Closing the page ends a drive log. The browser asks first, in its own words.
    const onLeave = (e) => {
      if (!garage.busyRecording) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onLeave);
    // Nor may a careless swipe reload it: Chrome's pull-to-refresh listens to the root element.
    const root = document.documentElement.style;
    const before = root.overscrollBehavior;
    root.overscrollBehavior = "none";
    return () => {
      root.overscrollBehavior = before;
      window.removeEventListener("beforeunload", onLeave);
      garage.disconnect();
    };
  }, [garage]);

  return (
    <GarageContext.Provider value={garage}>
      <Helmet>
        <title>TwoBay</title>
        <meta name="robots" content="noindex, nofollow" />
      </Helmet>
      <Shell />
    </GarageContext.Provider>
  );
};

export default Car;
