import "@testing-library/jest-dom";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import Car from "./Car";
import { time } from "./core/time.mjs";

/*
 * The page, end to end, against the simulated adapter and cars: everything from
 * the tap to the text on screen is real except Bluetooth. Time runs fast, so a
 * minute's drive fits into a test.
 */

let speed;
const real = { ...time };
const TEXTS = "V\tB108D\tHVAC air mix door right\tc\nP\tP2181\tCooling system performance\tc\n";

const Where = () => {
  const { search } = useLocation();
  return <output data-testid="where">{search}</output>;
};

function open(at = "/car") {
  return render(
    <HelmetProvider>
      <MemoryRouter initialEntries={[at]}>
        <Car />
        <Where />
      </MemoryRouter>
    </HelmetProvider>,
  );
}

const button = (name) => screen.getByRole("button", { name });
const tab = (name) => fireEvent.click(within(screen.getByRole("navigation", { name: "TwoBay" })).getByRole("button", { name }));
/** The innermost list entry with this text: a module, or a gauge. */
const entry = (text) => screen.getAllByRole("listitem").filter((li) => within(li).queryByText(text)).pop();
const title = () => screen.getByRole("heading", { level: 1 }).textContent;
const soon = (check) => waitFor(check, { timeout: 15000, interval: 20 });

async function connect() {
  fireEvent.click(button("Simulator"));
  await soon(() => expect(screen.getByText("The engine computer answers")).toBeInTheDocument());
}

function runAt(factor) {
  speed = factor;
  const start = performance.now();
  time.now = () => (performance.now() - start) * speed;
  time.setTimeout = (fn, ms) => setTimeout(fn, ms / speed);
}

beforeEach(() => {
  localStorage.clear();
  runAt(200);
  global.fetch = jest.fn(async () => ({ ok: true, text: async () => TEXTS }));
  // The engine updates the page on its own clock, not inside a test's act().
  global.IS_REACT_ACT_ENVIRONMENT = false;
});
afterEach(() => {
  Object.assign(time, real);
  delete navigator.bluetooth;
});
jest.setTimeout(40000);

test("opens without a car, and says what this browser can't do", () => {
  open();
  expect(button(/Golf R/)).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText(/can't talk to Bluetooth adapters/)).toBeInTheDocument();
  expect(button("Find adapter")).toBeDisabled();
  expect(fetch).toHaveBeenCalledWith("/assets/car/dtc.txt");
  tab("Scan");
  expect(button("Connect on the Car tab first")).toBeDisabled();
  tab("Live");
  expect(screen.getByText(/Connect on the Car tab/)).toBeInTheDocument();
  tab("Tools");
  expect(button("Search")).toBeDisabled();
});

test("asks the browser for the adapter straight from the tap", async () => {
  const requestDevice = jest.fn(async () => {
    throw Object.assign(new Error("User cancelled the requestDevice() chooser."), { name: "NotFoundError" });
  });
  Object.defineProperty(navigator, "bluetooth", { configurable: true, value: { requestDevice } });
  open();
  fireEvent.click(button("Find adapter"));
  expect(requestDevice).toHaveBeenCalledTimes(1);
  expect(requestDevice.mock.calls[0][0].filters).toContainEqual({ namePrefix: "VEEPEAK" });
  expect(await screen.findByText(/missing from the list/)).toBeInTheDocument();
  const copied = [];
  navigator.clipboard = { writeText: async (text) => copied.push(text) };
  fireEvent.click(button("Copy what went wrong"));
  await soon(() => expect(button("Copied")).toBeInTheDocument());
  expect(copied[0]).toMatch(/NotFoundError: User cancelled/);
  fireEvent.click(button(/Show every Bluetooth device/));
  expect(requestDevice.mock.calls[1][0].acceptAllDevices).toBe(true);
  await soon(() => expect(button("Find adapter")).toBeEnabled());
});

test("Golf: scan, read a fault, clear it after asking", async () => {
  open();
  await connect();
  tab("Scan");
  fireEvent.click(button("Scan all modules"));
  expect(title()).toBe("Scanning Golf R");
  await soon(() => expect(title()).toBe("5 codes"));
  expect(screen.getByText("Simulated car. These codes are made up.")).toBeInTheDocument();
  expect(screen.getByText("HVAC air mix door right: actuator stuck")).toBeInTheDocument();
  expect(screen.getByRole("img", { name: "17 of 17 modules answered" })).toBeInTheDocument();

  // The whole report as text, also where the clipboard is refused.
  const copied = [];
  navigator.clipboard = { writeText: async (text) => copied.push(text) };
  fireEvent.click(button("Copy"));
  await soon(() => expect(button("Copied")).toBeInTheDocument());
  expect(copied[0]).toMatch(/17 of 17 modules answered, 5 codes/);
  await soon(() => expect(button("Copy")).toBeInTheDocument());
  delete navigator.clipboard;
  document.execCommand = () => {
    const field = screen.getByDisplayValue(/modules answered/);
    expect(field).toHaveFocus();
    return copied.push(field.value) > 0;
  };
  fireEvent.click(button("Copy"));
  await soon(() => expect(button("Copied")).toBeInTheDocument());
  expect(copied[1]).toBe(copied[0]);
  delete document.execCommand;

  // One module, and only after a second yes.
  const climate = entry(/Climate control/);
  fireEvent.click(within(climate).getByRole("button", { name: "Clear this module" }));
  const dialog = screen.getByRole("alertdialog", { name: "Clear 1 code?" });
  expect(within(dialog).getByRole("button", { name: "Keep them" })).toHaveFocus();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(title()).toBe("5 codes");

  fireEvent.click(within(climate).getByRole("button", { name: "Clear this module" }));
  fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Clear" }));
  // The simulated Golf drives and stops in turn: either answer is right, silence is not.
  await soon(() => expect(screen.getByText(/after clearing|km\/h/)).toBeInTheDocument());

  fireEvent.click(button("Close"));
  expect(title()).toBe("Scan Golf R");
  expect(screen.getByText("Earlier scans")).toBeInTheDocument();
});

/* eslint-disable testing-library/no-container, testing-library/no-node-access -- drawings are hidden from the roles the other tests go by */
test("Cayenne: the pin 3 lead gets its own scan, after a second yes", async () => {
  open();
  fireEvent.click(button(/Cayenne S/));
  await connect();
  tab("Scan");
  fireEvent.click(button("Scan with the pin 3 lead"));
  expect(title()).toBe("Scan Cayenne S");
  fireEvent.click(button("It is parked, start"));
  expect(title()).toBe("Scanning Cayenne S");
  await soon(() => expect(screen.getByRole("img", { name: /of 17 modules answered/ })).toBeInTheDocument());
  expect(screen.getByText(/with the pin 3 lead/)).toBeInTheDocument();
  // The engine and gearbox are on the other pin.
  expect(screen.queryByText("Engine")).toBeNull();
});

test("the page wears the chosen car's cluster, and the needle sweeps once when the car answers", async () => {
  const { container } = open();
  const page = container.querySelector(".tb");
  const needle = () => container.querySelector(".tb-needle");
  const at = () => Number(needle().style.getPropertyValue("--p"));
  const way = () => container.querySelector(".tb-view").style.getPropertyValue("--way");
  expect(page).toHaveAttribute("data-car", "golf");
  expect(container.querySelector(".tb-dial")).toHaveClass("is-digital", "is-off");
  fireEvent.click(button(/Cayenne S/));
  expect(page).toHaveAttribute("data-car", "cayenne");
  expect(container.querySelector(".tb-dial")).not.toHaveClass("is-digital");
  fireEvent.click(button(/Golf R/));

  expect(needle()).not.toHaveClass("is-sweep");
  expect(at()).toBe(0);
  await connect();
  expect(needle()).toHaveClass("is-sweep");
  await soon(() => expect(at()).toBeGreaterThan(0.2));

  // Screens come from the side of their tab, and coming back is no second ignition.
  tab("Live");
  expect(way()).toBe("1");
  await soon(() => expect(container.querySelectorAll(".tb-gauge.is-dial .tb-needle")).toHaveLength(2));
  tab("Car");
  expect(way()).toBe("-1");
  expect(needle()).not.toHaveClass("is-sweep");
  fireEvent.click(button("Disconnect"));
  await soon(() => expect(at()).toBe(0));
});
/* eslint-enable testing-library/no-container, testing-library/no-node-access */

test("Live values run while they are looked at, and a recording lands in the tools", async () => {
  open();
  await connect();
  tab("Live");
  await soon(() => expect(screen.getByText(/updates a second/)).toBeInTheDocument());
  const rpm = entry(/Engine speed/);
  await soon(() => expect(Number(within(rpm).getByText(/^\d+$/, { selector: "b" }).textContent)).toBeGreaterThan(600));
  fireEvent.click(button("Record"));
  await soon(() => expect(screen.getByText(/Recording, [2-9]/)).toBeInTheDocument());
  tab("Car");
  const strip = await screen.findByRole("button", { name: /Recording live values/ });
  expect(button(/Cayenne S/)).toBeDisabled();
  fireEvent.click(strip);
  fireEvent.click(button("Stop recording"));
  await soon(() => expect(button("Record")).toBeEnabled());
  tab("Tools");
  await soon(() => expect(screen.getByText(/^SIMULATED-golf-live-/)).toBeInTheDocument());

  tab("Live");
  fireEvent.click(button("Knock"));
  expect(button("Knock")).toHaveAttribute("aria-pressed", "true");
  await soon(() => expect(within(entry(/Knock correction, cylinder 3/)).getByText(/^-?\d\.\d$/)).toBeInTheDocument());
  fireEvent.click(button("Choose values"));
  const sheet = screen.getByRole("dialog", { name: "Values to show" });
  fireEvent.change(within(sheet).getByRole("searchbox", { name: "Filter values" }), { target: { value: "clutch 1" } });
  expect(within(sheet).getAllByRole("checkbox")).toHaveLength(3);
  fireEvent.change(within(sheet).getByRole("searchbox", { name: "Filter values" }), { target: { value: "" } });
  fireEvent.click(within(sheet).getByRole("checkbox", { name: /Outside temperature/ }));
  fireEvent.click(within(sheet).getByRole("button", { name: "Done" }));
  expect(screen.getByRole("heading", { name: "Outside temperature" })).toBeInTheDocument();
  expect(JSON.parse(localStorage.getItem("twobay.gauges.golf"))).toContain("aat");
});

test("Golf: watching a drive catches the steering column going silent", async () => {
  runAt(10); // any faster and the simulated dropout is over before the page has caught up
  open();
  await connect();
  fireEvent.click(button(/Catch the dropouts/));
  expect(screen.getByTestId("where")).toHaveTextContent("?job=watch");
  fireEvent.click(button("Start watching"));
  await soon(() => expect(screen.getByText(/All 16 modules answer/)).toBeInTheDocument());
  await soon(() => expect(screen.getByText("Steering column (J527) is gone")).toBeInTheDocument());
  await soon(() => expect(screen.getByText(/fault live/)).toBeInTheDocument());
  // The log goes on on another tab, and nothing there can end it by accident.
  tab("Scan");
  expect(button("Scan all modules")).toBeDisabled();
  fireEvent.click(button(/Watching for dropouts/));
  fireEvent.click(button("Stop"));
  await soon(() => expect(screen.getByRole("heading", { name: "Result" })).toBeInTheDocument());
  expect(screen.getByText(/First dropout after .*Steering column/)).toBeInTheDocument();
  expect(button("Share data")).toBeEnabled();
});

test("Cayenne: warning, brakes, wheel speeds", async () => {
  open();
  fireEvent.click(button(/Cayenne S/));
  expect(screen.getByText(/Don't drive it until/)).toBeInTheDocument();
  await connect();
  fireEvent.click(button(/ABS and PSM lights/));
  expect(button("Show wheel speeds")).toBeDisabled();
  fireEvent.click(button("Read the brake unit"));
  await soon(() => expect(screen.getByText(/Wheel speed sensor, front left/)).toBeInTheDocument());
  await soon(() => expect(button("Show wheel speeds")).toBeEnabled());
  fireEvent.click(button("Show wheel speeds"));
  const corner = await screen.findByRole("button", { name: /Front right/ }, { timeout: 15000 });
  fireEvent.click(corner);
  expect(corner).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(button("Stop"));
  await soon(() => expect(button("Show wheel speeds")).toBeEnabled());
});

test("every guided test opens, and an unknown one falls back to the car", () => {
  const view = open();
  for (const name of [/Catch the dropouts/, /Passenger door handle/, /Boost and knock/, /Charging voltage/]) {
    fireEvent.click(button(name));
    expect(screen.getByText("Connect on the Car tab first.")).toBeInTheDocument();
    fireEvent.click(button("Golf R"));
  }
  fireEvent.click(button(/Cayenne S/));
  for (const name of [/ABS and PSM/, /Charging voltage/, /Valve lift/, /Thermostat/]) {
    fireEvent.click(button(name));
    expect(screen.getByText("Connect on the Car tab first.")).toBeInTheDocument();
    fireEvent.click(button("Cayenne S"));
  }
  // A plain scan needs a car first.
  fireEvent.click(button(/Air suspension/));
  expect(screen.getByText("Connect to the adapter first.")).toBeInTheDocument();
  view.unmount();
  open("/car?job=nonsense");
  expect(button("Simulator")).toBeInTheDocument();
});

test("codes can be looked up without a car", async () => {
  open("/car?tab=tools");
  const box = screen.getByRole("searchbox", { name: "Code or words" });
  fireEvent.change(box, { target: { value: "p150d" } });
  await soon(() => expect(screen.getByText("Timing chain stretched")).toBeInTheDocument());
  expect(screen.getByText(/chain checked before driving on/)).toBeInTheDocument();
  fireEvent.change(box, { target: { value: "zzzz" } });
  await soon(() => expect(screen.getByText("Not on the list.")).toBeInTheDocument());
  expect(button("Explore")).toBeDisabled();
  expect(within(screen.getByRole("combobox", { name: "Module" })).queryByText("Airbag")).toBeNull();
});

test("Golf: the boost log runs, says what it sees, and stops", async () => {
  open();
  await connect();
  fireEvent.click(button(/Boost and knock/));
  fireEvent.click(button("Start logging"));
  await soon(() => expect(screen.getByText("Boost, highest")).toBeInTheDocument());
  await soon(() => expect(screen.getByText(/No full pull yet|The engine does what it is asked/)).toBeInTheDocument());
  tab("Live");
  expect(screen.getByText(/Something else is running/)).toBeInTheDocument();
  fireEvent.click(button(/Logging boost and knock/));
  fireEvent.click(button("Stop"));
  await soon(() => expect(button("Start logging")).toBeEnabled());
});

test("exploring a module can be started and stopped", async () => {
  open();
  await connect();
  tab("Tools");
  fireEvent.change(screen.getByRole("combobox", { name: "Module" }), { target: { value: "22" } });
  fireEvent.click(button("Explore"));
  // The simulated car drives and stops in turn: it starts, or says why not.
  await soon(() => expect(screen.getByText(/found$|km\/h/)).toBeInTheDocument());
  if (screen.queryByRole("button", { name: "Stop" })) fireEvent.click(button("Stop"));
  await soon(() => expect(button("Explore")).toBeEnabled());
});

test("the terminal answers, and refuses to write", async () => {
  open();
  await connect();
  tab("Tools");
  const type = (text) => {
    fireEvent.change(screen.getByRole("textbox", { name: "Request" }), { target: { value: text } });
    fireEvent.click(button("Send"));
  };
  type("0105");
  await soon(() => expect(screen.getByText(/^> 0105/)).toBeInTheDocument());
  await soon(() => expect(button("Search")).toBeEnabled());
  type("2E2A07FF");
  await soon(() => expect(screen.getByText(/^> 2E2A07FF/)).toBeInTheDocument());
  expect(screen.queryByText(/62 ?2A/)).toBeNull();
});

// --- Service ----------------------------------------------------------------------------------

/** From the tab to one of its screens. */
function service(name) {
  tab("Service");
  fireEvent.click(button(name));
}
const dialog = () => screen.getByRole("alertdialog");
const inDialog = (name) => within(dialog()).getByRole("button", { name });

test("every service function of both cars opens, and leads back", () => {
  open("/car?tab=service");
  const all = { golf: 9, cayenne: 3 };
  for (const [id, n] of Object.entries(all)) {
    if (id === "cayenne") {
      tab("Car");
      fireEvent.click(button(/Cayenne S/));
      tab("Service");
    }
    const names = screen.getAllByRole("button").filter((b) => b.className.includes("tb-link")).map((b) => b.textContent);
    expect(names).toHaveLength(n);
    for (const name of names) {
      fireEvent.click(screen.getAllByRole("button").find((b) => b.textContent === name));
      expect(name.startsWith(title())).toBe(true);
      expect(screen.getByText("Connect on the Car tab first.")).toBeInTheDocument();
      fireEvent.click(within(screen.getByRole("main")).getByRole("button", { name: "Service" }));
      expect(title()).toBe("Service");
    }
  }
});

test("Golf: a coding bit is changed after asking, and the backup brings it back", async () => {
  open();
  await connect();
  service(/^Coding/);
  fireEvent.change(screen.getByRole("combobox", { name: "Module" }), { target: { value: "17" } });
  fireEvent.click(button("Read"));
  await soon(() => expect(button("Byte 1: A6")).toBeInTheDocument());
  expect(screen.queryByRole("button", { name: "Write" })).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: /Needle sweep/ }));
  fireEvent.click(button("Byte 1: A7"));
  expect(button("Bit 0")).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText("A6 → A7")).toBeInTheDocument();

  fireEvent.click(button("Write"));
  expect(within(dialog()).getByText("A6 → A7")).toBeInTheDocument();
  fireEvent.click(inDialog("Cancel"));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.queryByText("Backups")).toBeNull();
  fireEvent.click(button("Write"));
  fireEvent.click(inDialog("Write"));
  await soon(() => expect(screen.getByText(/Written and read back/)).toBeInTheDocument());

  const backups = screen.getByRole("list", { name: "Backups" });
  fireEvent.click(within(backups).getByRole("button", { name: "Load" }));
  await soon(() => expect(screen.getByText("A7 → A6")).toBeInTheDocument());
});

test("Golf: a service interval can be typed as a number", async () => {
  open();
  await connect();
  service(/^Adaptations/);
  expect(screen.getByRole("combobox", { name: "Known numbers" })).toHaveDisplayValue(/^22A4/);
  fireEvent.click(button("Read"));
  const box = await screen.findByRole("spinbutton", { name: "As a number" }, { timeout: 15000 });
  expect(box).toHaveValue(150);
  fireEvent.change(box, { target: { value: "300" } });
  expect(screen.getByText("96 → 2C")).toBeInTheDocument();
  fireEvent.change(box, { target: { value: "99999" } });
  expect(box).toHaveValue(300);
  fireEvent.click(button("Undo"));
  expect(box).toHaveValue(150);
  fireEvent.change(screen.getByRole("textbox", { name: /Number, four digits/ }), { target: { value: "f190" } });
  expect(button("Read")).toBeDisabled();
});

test("Golf: the service functions ask first, then say what happened", async () => {
  open();
  await connect();
  service(/^Service reminder/);
  fireEvent.click(button("Reset the inspection"));
  fireEvent.click(inDialog("Reset"));
  await soon(() => expect(screen.getByText(/starts again from zero/)).toBeInTheDocument());
  expect(screen.getByText("0 km")).toBeInTheDocument();

  service(/^New battery/);
  fireEvent.click(button("Read the record"));
  await soon(() => expect(screen.getByText("VA0 1234567890")).toBeInTheDocument());
  fireEvent.click(button("Register a new battery"));
  fireEvent.click(inDialog("Register"));
  await soon(() => expect(screen.getByText(/new serial number, so/)).toBeInTheDocument());

  service(/^Rear brake pads/);
  fireEvent.click(button("Wind back"));
  fireEvent.click(inDialog("Wind back"));
  await soon(() => expect(screen.getByText(/says it has ended/)).toBeInTheDocument());
  expect(screen.queryByText(/new serial number, so/)).toBeNull();
});

test("Cayenne: a module leads through its outputs, and the emission test is read", async () => {
  open();
  fireEvent.click(button(/Cayenne S/));
  await connect();
  service(/^Output tests/);
  expect(screen.getByText(/Scan the car first/)).toBeInTheDocument();
  tab("Car");
  fireEvent.click(button(/Air suspension/));
  await soon(() => expect(button("Share")).toBeInTheDocument());
  service(/^Output tests/);
  fireEvent.click(button("Start"));
  expect(within(dialog()).getByText(/raise or lower the car/)).toBeInTheDocument();
  fireEvent.click(inDialog("Start"));
  fireEvent.click(await screen.findByRole("button", { name: "Switch it on" }, { timeout: 15000 }));
  fireEvent.click(await screen.findByRole("button", { name: "Go to the next one" }, { timeout: 15000 }));
  await screen.findByRole("button", { name: "Switch it on" }, { timeout: 15000 });
  fireEvent.click(button("Stop"));
  await soon(() => expect(button("Start")).toBeEnabled());

  service(/^Emission test/);
  fireEvent.click(button("Read"));
  await soon(() => expect(screen.getByText("Would fail an emission test")).toBeInTheDocument());
  expect(screen.getByRole("heading", { name: "When P1373 was stored" })).toBeInTheDocument();
  expect(screen.getAllByRole("listitem").some((li) => li.textContent === "Fuel vapour (EVAP)Not done")).toBe(true);
});
