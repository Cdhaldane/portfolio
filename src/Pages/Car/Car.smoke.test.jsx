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
  fireEvent.click(await screen.findByRole("button", { name: /Show every Bluetooth device/ }));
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

test("Live values run while they are looked at, and a recording lands in the tools", async () => {
  open();
  await connect();
  tab("Live");
  await soon(() => expect(screen.getByText(/updates a second/)).toBeInTheDocument());
  const rpm = entry(/Engine speed/);
  await soon(() => expect(Number(within(rpm).getByText(/^\d+$/).textContent)).toBeGreaterThan(600));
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
  fireEvent.click(button("Choose values"));
  const sheet = screen.getByRole("dialog", { name: "Values to show" });
  fireEvent.click(within(sheet).getByRole("checkbox", { name: /Outside temperature/ }));
  fireEvent.click(within(sheet).getByRole("button", { name: "Done" }));
  expect(screen.getByRole("heading", { name: "Outside temperature" })).toBeInTheDocument();
  expect(JSON.parse(localStorage.getItem("twobay.gauges.golf"))).toContain("aat");
});

test("Golf: watching a drive catches the steering column going silent", async () => {
  runAt(20); // any faster and the simulated dropout is over between two rounds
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
  for (const name of [/Catch the dropouts/, /Passenger door handle/, /Charging voltage/]) {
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
