import type { Db } from "@qualifly/db";
import type { BlobStore } from "@qualifly/platform";

/** Everything API handlers need from the outside world, injected per request. */
export interface ApiDeps {
  db: Db;
  blobs: BlobStore;
  /** Checks that R2 is reachable without reading data. */
  pingStorage: () => Promise<void>;
  version: string;
}
