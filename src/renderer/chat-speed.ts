export type ChatSpeed = "fast" | "default" | "auto";

export function parseFastCommand(argument: string): ChatSpeed | undefined {
  switch (argument.trim().toLowerCase()) {
    case "":
    case "on":
      return "fast";
    case "off":
      return "default";
    case "auto":
      return "auto";
  }
}

export function draftSpeed(key: string, storage: Storage = localStorage): ChatSpeed {
  const value = storage.getItem("relay.chatSpeed:" + key);
  return value === "fast" || value === "default" ? value : "auto";
}

export function setDraftSpeed(key: string, speed: ChatSpeed, storage: Storage = localStorage) {
  if (speed === "auto") storage.removeItem("relay.chatSpeed:" + key);
  else storage.setItem("relay.chatSpeed:" + key, speed);
}
