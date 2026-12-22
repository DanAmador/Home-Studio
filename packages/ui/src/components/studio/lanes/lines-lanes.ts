import { registerLane } from "../lanes";
import { linesLane } from "./lines-lane";

registerLane(linesLane("step", "Steps"));
registerLane(linesLane("action", "Actions"));
registerLane(linesLane("sound", "Sounds"));
