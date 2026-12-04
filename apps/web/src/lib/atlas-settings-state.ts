import type { BeaconProfile } from "@thoughts-on-things/beacon-protocol/management";
import type { SettingsSaveState } from "./actions/settings-state";

export function atlasListedState(
  initialListed: boolean,
  state: SettingsSaveState,
): boolean {
  return state.ok && typeof state.atlas?.listed === "boolean"
    ? state.atlas.listed
    : initialListed;
}

export function atlasProfileState(
  initialProfile: BeaconProfile,
  state: SettingsSaveState,
): BeaconProfile {
  return state.ok && state.atlas?.profile ? state.atlas.profile : initialProfile;
}
