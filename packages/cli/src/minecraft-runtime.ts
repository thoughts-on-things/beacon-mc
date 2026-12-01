export type MinecraftRuntimePreset = {
  id: string;
  label: string;
  mcImage: string;
  mcVersion: string;
  javaVersion: string;
  description: string;
  recommended?: boolean;
};

export const RECOMMENDED_MINECRAFT_IMAGE = "itzg/minecraft-server:java25";
export const RECOMMENDED_MINECRAFT_VERSION = "26.3";

export const minecraftRuntimePresets: readonly MinecraftRuntimePreset[] = [
  {
    id: "mc-26-java25",
    label: "Minecraft 26.3 / Java 25",
    mcImage: RECOMMENDED_MINECRAFT_IMAGE,
    mcVersion: RECOMMENDED_MINECRAFT_VERSION,
    javaVersion: "25",
    description: "Recommended for new Beacon installs and the current Paper 26.x line.",
    recommended: true,
  },
  {
    id: "mc-1-21-java21",
    label: "Minecraft 1.21.11 / Java 21",
    mcImage: "itzg/minecraft-server:java21",
    mcVersion: "1.21.11",
    javaVersion: "21",
    description: "For existing 1.21-era worlds that are not ready for the 26.x world upgrade.",
  },
  {
    id: "mc-1-20-java17",
    label: "Minecraft 1.20.4 / Java 17",
    mcImage: "itzg/minecraft-server:java17",
    mcVersion: "1.20.4",
    javaVersion: "17",
    description: "For older plugin/mod stacks before the Java 21 requirement.",
  },
];

export function minecraftRuntimePresetById(id: string): MinecraftRuntimePreset | undefined {
  return minecraftRuntimePresets.find((preset) => preset.id === id);
}
