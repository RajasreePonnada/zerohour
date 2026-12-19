// Which deployment the app talks to. For now, the local test chain only;
// the file is written by `npm run seed`.

import local from "../deployments/local.json";
import type { Deployment } from "./chain.ts";

export const deployment = local as Deployment;
