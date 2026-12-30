import "server-only";

import {
  getConfigManaged,
  type ConfigManagedSection,
} from "@beacon/shared/config-managed-service";
import { db } from "@/db/client";

// Check ownership once for both the panel and its controls. A section
// can be managed even when the operator didn't specify a source.
export function managedSection(section: ConfigManagedSection) {
  const managed = getConfigManaged(db);
  return managed.sections.includes(section) ? managed : null;
}
