import { Fragment } from "react";
import { LinkPanel, useGarageState } from "./bits";

/* What changes the car or tests its parts. Each entry is a screen of its own. */

const ServiceTab = ({ onJob }) => {
  const car = useGarageState("car");
  return (
    <>
      <header className="tb-title">
        <h1>Service</h1>
        <p className="tb-muted">Most of these change the car or move something in it. Those ask first, and refuse while the car moves or the battery is low.</p>
      </header>
      {Object.entries(car.services).map(([group, list]) => (
        <Fragment key={group}>
          <h2 className="tb-heading">{group}</h2>
          <div className="tb-list">
            {list.map((s) => (
              <LinkPanel key={s.job} job={s.job} title={s.title} text={s.why} onClick={() => onJob(s.job)} />
            ))}
          </div>
        </Fragment>
      ))}
      <p className="tb-muted">{car.cannot}</p>
    </>
  );
};

export default ServiceTab;
