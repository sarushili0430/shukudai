const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl ";

export const Kbd = ({ cap }: { cap: string }) => <kbd>{cap.replace("⌘", MOD)}</kbd>;
