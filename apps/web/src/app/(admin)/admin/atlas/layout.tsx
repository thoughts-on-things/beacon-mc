import type { ReactNode } from "react";

import { AtlasSubNav } from "./atlas-subnav";

// The root (admin) layout already wraps everything in AppChrome. This nested
// layout adds the sub-nav tab strip above every /admin/atlas/* page.
export default function AtlasLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <AtlasSubNav />
      {children}
    </>
  );
}
