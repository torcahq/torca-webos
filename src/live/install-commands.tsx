import { CopyLine } from "./copy-line";

/** The two commands that install torca and start it; shared by the welcome card and the setup screen. */
export function InstallCommands() {
  return (
    <div className="grid max-w-[60ch] gap-2">
      <CopyLine text="uv tool install --python 3.12 'torca-cli[claude]'" />
      <CopyLine text="torca up" />
    </div>
  );
}
