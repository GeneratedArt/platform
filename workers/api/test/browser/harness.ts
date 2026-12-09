// Component harness for REL-206/REL-208 browser tests. Not shipped; bundled at test time.
import { mountPicker } from "../../client/make/window-picker";
import { mountImportPanel } from "../../client/make/import-panel";
import { ImportClient } from "../../client/import/client";
import { fromColumns, segmentWindows, segmentWindowsSliced } from "../../client/make/window-segment";

(window as unknown as { GA: unknown }).GA = { mountPicker, mountImportPanel, ImportClient, fromColumns, segmentWindows, segmentWindowsSliced };
