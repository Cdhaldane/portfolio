import { useState } from "react";
import { hex } from "../core/bytes.mjs";
import { batteryText, nextBattery } from "../core/services.mjs";
import { Button, Confirm, Fact, Facts, Notice, Panel, Row, Steps, Working, useGarage, useGarageState } from "./bits";

/* The service functions of the Golf. What to do stands beside the button that does its part. */

/** What a service job says. One that must not end half way has no Stop. */
const Outcome = ({ jobs, stop = false }) => {
  const garage = useGarage();
  const s = useGarageState("service");
  if (!jobs.includes(s.job)) return null;
  return (
    <>
      {s.running && <Working text={s.step} onStop={stop ? () => garage.stop() : undefined} />}
      {s.message && <Notice>{s.message}</Notice>}
      {s.done && (
        <Panel tone="good">
          <p role="status">{s.done}</p>
        </Panel>
      )}
    </>
  );
};

/** Said wherever the number of a function is worked out and not confirmed. */
const Unproven = () => (
  <Notice>
    The number of this function comes from the documentation of another program, CarPort, and is not confirmed on a Golf R. The page first asks the module whether it knows the number, and starts nothing if it does not.
  </Notice>
);

export const Reminder = ({ ready }) => {
  const garage = useGarage();
  const { counters } = useGarageState("service");
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Button kind="main" disabled={!ready} onClick={() => garage.readService()}>
        Read the counters
      </Button>
      <Outcome jobs={["reminder"]} />
      {counters?.length > 0 && (
        <Panel>
          <Facts>
            {counters.map((c) => (
              <Fact key={c.did} label={c.label} value={c.value} />
            ))}
          </Facts>
        </Panel>
      )}
      <h2 className="tb-heading">Inspection</h2>
      <p className="tb-muted">Sets the distance and the days since the last inspection to zero in the cluster.</p>
      <Button disabled={!ready} onClick={() => setAsking(true)}>
        Reset the inspection
      </Button>
      <h2 className="tb-heading">Oil change</h2>
      <p className="tb-muted">What a tool writes for this one is not published, but the car does it without a tool.</p>
      <p>With round dials:</p>
      <Steps>
        {[
          "Ignition off. Press and hold the 0.0/SET button in the cluster.",
          "Switch the ignition on and keep holding until the cluster asks whether to reset the oil change service.",
          "Let go, then press the button briefly to confirm.",
        ]}
      </Steps>
      <p>With the digital cockpit:</p>
      <Steps>{["Ignition on. Open the driving data and go to the range.", "Hold OK on the steering wheel for about 10 seconds.", "Choose the oil change service and confirm the reset."]}</Steps>
      {asking && (
        <Confirm title="Reset the inspection?" go="Reset" onClose={() => setAsking(false)} onGo={() => garage.resetInspection()}>
          <p>The cluster forgets how long ago the last inspection was. The old numbers are saved under Adaptations, so they can be written back.</p>
          <p className="tb-muted">Engine off, ignition on, until it is done.</p>
        </Confirm>
      )}
    </>
  );
};

export const Battery = ({ ready }) => {
  const garage = useGarage();
  const { battery } = useGarageState("service");
  const [asking, setAsking] = useState(false);
  const next = battery && nextBattery(battery);
  return (
    <>
      <p className="tb-muted">
        The gateway keeps the size, kind, maker and serial number of the battery. A new serial number tells it that a new battery is in. This is for one of the same size and kind. For another one, a workshop tool is the safer way.
      </p>
      <Button kind="main" disabled={!ready} onClick={() => garage.readBattery()}>
        Read the record
      </Button>
      <Outcome jobs={["battery"]} />
      {battery && (
        <Panel>
          <Facts>
            <Fact label={next ? "Maker and serial" : "Record"} value={batteryText(battery)} />
            {next && <Fact label="With a new battery" value={batteryText(next)} />}
            {next && <Fact label="Whole record" value={hex(battery, " ")} />}
          </Facts>
        </Panel>
      )}
      {battery && !next && <Notice>This record looks different from the documented ones, so the page does not change it.</Notice>}
      {next && (
        <Button disabled={!ready} onClick={() => setAsking(true)}>
          Register a new battery
        </Button>
      )}
      <p className="tb-muted">Raising the serial number by one follows the documentation of CarPort. It is not confirmed on a Golf R.</p>
      {asking && (
        <Confirm title="Register a new battery?" go="Register" onClose={() => setAsking(false)} onGo={() => garage.registerBattery()}>
          <p>Only do this when a new battery of the same size and kind is really in the car. The car would otherwise charge the old one like a new one.</p>
          <p className="tb-muted">Engine off, ignition on, until it is done. The old record is saved first.</p>
        </Confirm>
      )}
    </>
  );
};

const Routine = ({ id, ready, steps, title, children }) => {
  const garage = useGarage();
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Unproven />
      <Steps>{steps}</Steps>
      <Button kind="main" disabled={!ready} onClick={() => setAsking(true)}>
        Start
      </Button>
      <Outcome jobs={[id]} stop />
      {asking && (
        <Confirm title={title} go="Start" onClose={() => setAsking(false)} onGo={() => garage.runRoutine(id)}>
          {children}
        </Confirm>
      )}
    </>
  );
};

export const Steering = ({ ready }) => (
  <Routine
    id="steering"
    ready={ready}
    title="Teach the steering angle?"
    steps={[
      "Park on level ground, wheels straight ahead. Start the engine and let it idle.",
      "Press Start here. The page logs in to the steering and starts the function, which runs for up to two minutes.",
      "Turn the wheel all the way left and hold it for 5 seconds, then all the way right for 5 seconds, then back to straight.",
      "Wait until the page says it has ended. Ignition off for 10 seconds, then on. Clear the codes and drive a short way.",
    ]}
  >
    <p>The steering turns from end to end. Is everybody clear of the front wheels?</p>
  </Routine>
);

export const Throttle = ({ ready }) => (
  <Routine
    id="throttle"
    ready={ready}
    title="Teach the throttle?"
    steps={[
      "Ignition on, engine off, foot off the pedal. The coolant should be between 5 and 95 °C, and the engine without codes.",
      "Press Start here. The throttle in the engine bay moves by itself, and can be heard.",
      "Afterwards leave the ignition off for 30 seconds.",
    ]}
  >
    <p>Keep fingers and tools out of the throttle: it closes with force.</p>
  </Routine>
);

export const Pads = ({ ready }) => {
  const garage = useGarage();
  const [asking, setAsking] = useState(null);
  return (
    <>
      <Notice tone="bad">
        The parking brake does not hold the car while it is wound back. Chock the front wheels before you start, and don&apos;t touch the parking brake switch until the last step is done.
      </Notice>
      <Unproven />
      <Steps>
        {[
          "Connect a charger. Ignition on, engine off, parking brake released, front wheels chocked, rear raised.",
          "Wind the brake back here and wait 30 seconds. Both motors can be heard.",
          "Change the pads and push the pistons in.",
          "Put everything back on, and press the brake pedal until it is firm.",
          "Wind the brake out here. Then pull and release the switch, clear the codes, and check that the parking brake holds.",
        ]}
      </Steps>
      <Row>
        <Button kind="main" disabled={!ready} onClick={() => setAsking("padsOpen")}>
          Wind back
        </Button>
        <Button kind="main" disabled={!ready} onClick={() => setAsking("padsClose")}>
          Wind out
        </Button>
      </Row>
      <Outcome jobs={["padsOpen", "padsClose"]} />
      <p className="tb-muted">If the brake unit refuses to wind out again, it takes a workshop tool, and until then the car has no parking brake.</p>
      {asking === "padsOpen" && (
        <Confirm title="Wind the parking brake back?" go="Wind back" kind="danger" onClose={() => setAsking(null)} onGo={() => garage.runRoutine("padsOpen")}>
          <p>The car can roll away. Are the front wheels chocked, and is a charger connected?</p>
          <p className="tb-muted">It starts only when the brake unit knows both steps, this one and the way back.</p>
        </Confirm>
      )}
      {asking === "padsClose" && (
        <Confirm title="Wind the parking brake out?" go="Wind out" kind="danger" onClose={() => setAsking(null)} onGo={() => garage.runRoutine("padsClose")}>
          <p>The motors press the pads against the discs. Are the pads and calipers back on, and all hands out of the way?</p>
        </Confirm>
      )}
    </>
  );
};
