import css from "./style.css";
import config from "../rssspool.json";
import custom from "../custom.css";
import { createPublisher, worker } from "./worker-core.js";

export const Publisher = createPublisher({ config, custom, css });
export default worker;
