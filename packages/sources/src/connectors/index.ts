import type { ATS } from "@qualifly/core";
import type { Connector } from "../types";
import { ashby } from "./ashby";
import { greenhouse } from "./greenhouse";
import { lever } from "./lever";
import { workable } from "./workable";

/** One connector per ATS (Spec 01 §5.2, Q11). */
export const CONNECTORS: Record<ATS, Connector> = { greenhouse, lever, ashby, workable };

export { parseGreenhouseQuestions } from "./greenhouse";
export { LEVER_HOSTS, LEVER_PAGE_SIZE } from "./lever";
export { ashby, greenhouse, lever, workable };
