import { lazy, Suspense } from "react";
import { Routes, Route, useLocation } from "react-router-dom";
import PageTransition, {
  DelayedFallback,
} from "./Components/PageTransition/PageTransition";
import SmoothScroll from "./Components/SmoothScroll/SmoothScroll";
import ThemeSwitch from "./DevComponents/ThemeSwitch/ThemeSwitch";
import AppSidebar from "./Components/AppSidebar/AppSidebar";
import DashboardGate from "./Pages/Dashboard/DashboardGate";
import CommandPalette from "./Components/CommandPalette/CommandPalette";
import { Analytics } from "@vercel/analytics/react";
import { SpeedInsights } from "@vercel/speed-insights/react";

import "./App.css";

// Code-split each route so the initial bundle stays small.
const LandingPage = lazy(() => import("./Pages/Landing/Landing"));
const WorkPage = lazy(() => import("./Pages/Work/Work"));
const AboutPage = lazy(() => import("./Pages/About/About"));
const ContactPage = lazy(() => import("./Pages/Contact/Contact"));
const Showcase = lazy(() => import("./Pages/Showcase/Showcase"));
const Dashboard = lazy(() => import("./Pages/Dashboard/Dashboard"));
const ImposterGame = lazy(() =>
  import("./Pages/Dashboard/ImposterGame/ImposterGame")
);
const MiniCrossword = lazy(() =>
  import("./Pages/Dashboard/MiniCrossword/MiniCrossword")
);
const Wavelength = lazy(() => import("./Pages/Dashboard/Wavelength/Wavelength"));
const Fishbowl = lazy(() => import("./Pages/Dashboard/Fishbowl/Fishbowl"));
const Charades = lazy(() => import("./Pages/Dashboard/Charades/Charades"));
const Nightcap = lazy(() => import("./Pages/Dashboard/Nightcap/Nightcap"));
const DeadReckoning = lazy(() =>
  import("./Pages/Dashboard/DeadReckoning/DeadReckoning")
);
const TopFive = lazy(() => import("./Pages/Dashboard/TopFive/TopFive"));
const Jeopardrink = lazy(() => import("./Pages/Dashboard/Jeopardrink/Jeopardrink"));
// The players' buzzer is public (outside the dashboard gate) so friends can
// join from their phones with just the host's room code.
const JeopardrinkBuzzer = lazy(() =>
  import("./Pages/Dashboard/Jeopardrink/buzzer/Buzzer")
);
const Services = lazy(() => import("./Pages/Services/Services"));
const Edusim = lazy(() => import("./Pages/Work/Edusim"));
const Vxnessa = lazy(() => import("./Pages/Work/Vxnessa"));
const Marz = lazy(() => import("./Pages/Work/Marz"));
const Timeslot = lazy(() => import("./Pages/Work/Timeslot"));
const NotFound = lazy(() => import("./Pages/NotFound/NotFound"));
const Guestbook = lazy(() => import("./Pages/Guestbook/Guestbook"));
const Writing = lazy(() => import("./Pages/Writing/Writing"));
const Post = lazy(() => import("./Pages/Writing/Post"));
// Lazy: only visitors who actually hit /budgetter load it. It signs in with
// our own user table, not Clerk.
const BudgetGate = lazy(() => import("./Pages/Budgetter/BudgetGate"));
const Budgetter = lazy(() => import("./Pages/Budgetter/Budgetter"));
// Hidden game launcher (GALLOWS_HYMN.md §18.2). The game itself is a separate
// Vite app served from /hymn/, so this route only carries the launcher.
const GallowsHymn = lazy(() =>
  import("./Pages/GallowsHymn/GallowsHymnLauncher")
);
// Lazy so the Clerk SDK only loads for the private /bowler league tracker.
const BowlerGate = lazy(() => import("./Pages/Bowler/BowlerGate"));
const Bowler = lazy(() => import("./Pages/Bowler/Bowler"));
const BowlerLane = lazy(() => import("./Pages/Bowler/LaneMode"));
// ...and for the private /garage car log (datalogs, work log, service).
const GarageGate = lazy(() => import("./Pages/Garage/GarageGate"));
const Garage = lazy(() => import("./Pages/Garage/Garage"));
// ...and for the private /pantry kitchen (receipts, stock, list, recipes).
// Its kitchen display sits outside the gate: it signs in with a token.
const PantryGate = lazy(() => import("./Pages/Pantry/PantryGate"));
const Pantry = lazy(() => import("./Pages/Pantry/Pantry"));
const PantryKitchen = lazy(() => import("./Pages/Pantry/Kitchen"));
// Public daily history lessons (/acta). Its desk loads Clerk on its own.
const Acta = lazy(() => import("./Pages/Acta/Acta"));
// Hidden geography trainer (/geo): a globe, a daily ten and unlimited training.
// three.js and the atlas load inside the page, behind its first paint.
const Geo = lazy(() => import("./Pages/Geo/Geo"));
// Hidden car diagnosis (/car): fault codes and live values over Web Bluetooth.
const Car = lazy(() => import("./Pages/Car/Car"));
// Dev-only design preview (mock data, no auth) — dead-code eliminated from
// production builds by the NODE_ENV check at the route below.
const BudgetPreview =
  process.env.NODE_ENV === "development"
    ? lazy(() => import("./Pages/Budgetter/DevPreview"))
    : null;

const App = () => {
  // Held here and handed to both <PageTransition> and <Routes>: during an exit
  // the outgoing page must keep rendering the route it was mounted with, not
  // the one being navigated to.
  const location = useLocation();

  return (
    <div className="main">
      <ThemeSwitch className="global-theme" />
      <AppSidebar />
      <SmoothScroll />
      <Analytics />
      <SpeedInsights />
      <CommandPalette />
      <PageTransition location={location}>
        <Suspense fallback={<DelayedFallback />}>
          <Routes location={location}>
            <Route path="/" element={<LandingPage />} />
            <Route path="/services" element={<Services />} />
            <Route path="/work" element={<WorkPage />} />
            <Route path="/work/edusim" element={<Edusim />} />
            <Route path="/work/vxnessa" element={<Vxnessa />} />
            <Route path="/work/marz" element={<Marz />} />
            <Route path="/work/timeslot" element={<Timeslot />} />
            <Route path="/about" element={<AboutPage />} />
            <Route path="/contact" element={<ContactPage />} />
            <Route path="/showcase" element={<Showcase />} />
            <Route path="/guestbook" element={<Guestbook />} />
            <Route path="/writing" element={<Writing />} />
            <Route path="/writing/:slug" element={<Post />} />
            <Route path="/dashboard" element={<DashboardGate />}>
              <Route index element={<Dashboard />} />
              <Route path="imposter" element={<ImposterGame />} />
              <Route path="crossword" element={<MiniCrossword />} />
              <Route path="wavelength" element={<Wavelength />} />
              <Route path="fishbowl" element={<Fishbowl />} />
              <Route path="charades" element={<Charades />} />
              <Route path="nightcap" element={<Nightcap />} />
              <Route path="reckoning" element={<DeadReckoning />} />
              <Route path="top5" element={<TopFive />} />
              <Route path="jeopardrink" element={<Jeopardrink />} />
            </Route>
            <Route path="/buzz" element={<JeopardrinkBuzzer />} />
            <Route path="/buzz/:code" element={<JeopardrinkBuzzer />} />
            <Route path="/gallows-hymn" element={<GallowsHymn />} />
            <Route path="/budgetter" element={<BudgetGate />}>
              <Route index element={<Budgetter />} />
            </Route>
            <Route path="/bowler" element={<BowlerGate />}>
              <Route index element={<Bowler />} />
              <Route path="lane" element={<BowlerLane />} />
            </Route>
            <Route path="/garage" element={<GarageGate />}>
              <Route index element={<Garage />} />
            </Route>
            <Route path="/pantry/kitchen" element={<PantryKitchen />} />
            <Route path="/pantry" element={<PantryGate />}>
              <Route index element={<Pantry />} />
            </Route>
            <Route path="/acta/*" element={<Acta />} />
            <Route path="/geo" element={<Geo />} />
            <Route path="/car" element={<Car />} />
            {BudgetPreview && (
              <Route path="/budgetter-preview" element={<BudgetPreview />} />
            )}
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
      </PageTransition>
    </div>
  );
};

export default App;
