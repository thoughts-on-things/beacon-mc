import { forwardRef } from "react";

import {
  LiveEarth,
  type GlobeBeacon,
  type GlobeNode,
  type LiveEarthHandle,
} from "@thoughts-on-things/beacon-ui/globe";

// The bright Beacon green for the cinematic globe panels — mirrors
// @thoughts-on-things/beacon-ui's --accent-strong (the gradient's bright top; the dark surfaces
// here run brighter than the native chrome's muted --accent). A literal
// because it feeds the WebGL renderer, where CSS vars can't reach.
const GLOBE_ACCENT = "#5bd98c";

const NO_BEACONS: GlobeBeacon[] = [];
const NO_NODES: GlobeNode[] = [];

/**
 * The shared live-earth globe. Used by the Library hero, the confirm screen,
 * and Browse so the LiveEarth wiring lives in one place. Beacons/nodes come from
 * the live directory; they default to empty (the bare earth) for decorative uses
 * like the confirm-screen backdrop. Browse forwards a ref to drive
 * `cameraEaseTo` and passes selection callbacks.
 */
export const BeaconGlobe = forwardRef<
  LiveEarthHandle,
  {
    highlightId?: string;
    height: number;
    beacons?: GlobeBeacon[];
    nodes?: GlobeNode[];
    /** Ambient auto-spin. On (default) for the hero; off for Browse so the
     *  globe holds after easing onto a selected beacon. */
    spin?: boolean;
    onSelectBeacon?: (id: string) => void;
    onSelectNode?: (code: string) => void;
  }
>(function BeaconGlobe(
  {
    highlightId,
    height,
    beacons = NO_BEACONS,
    nodes = NO_NODES,
    spin = true,
    onSelectBeacon,
    onSelectNode,
  },
  ref,
) {
  return (
    <LiveEarth
      ref={ref}
      beacons={beacons}
      nodes={nodes}
      highlightId={highlightId}
      accent={GLOBE_ACCENT}
      variant="globe"
      showHud={false}
      background="transparent"
      height={height}
      spin={spin}
      onSelectBeacon={onSelectBeacon}
      onSelectNode={onSelectNode}
    />
  );
});
