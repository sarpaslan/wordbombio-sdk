/// <reference path="../wordbomb.d.ts" />

interface BoardState {
  board: string[];
  endsAt: number;
}

interface SeatView {
  secret: string;
}

interface RoomOptions {
  level: "easy" | "hard";
  rounds: number;
  timer: boolean;
}

declare global {
  interface WbTypes {
    state: BoardState;
    view: SeatView;
    options: RoomOptions;
  }
}

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

const checks: [
  Equal<typeof wb.options, Readonly<RoomOptions>>,
  Equal<ReturnType<typeof wb.direction>, "ltr" | "rtl">,
  Equal<Parameters<typeof wb.solves>[2], "contains" | "starts" | "ends" | undefined>,
  Equal<Wb["options"], Readonly<Record<string, string | number | boolean>>>,
] = [true, true, true, true];

export async function typedClient(): Promise<number> {
  const ready = await wb.ready;
  const offState = wb.on("state", (next, previous) => {
    if (next && next.board !== previous?.board) next.board.join("");
  });
  wb.on("view", (view) => view?.secret.toUpperCase());
  wb.on("players", (players) => players.map((p) => p.sid));
  wb.on("host", (online) => online === true);
  wb.on("volume", (volume) => volume * 2);
  wb.on("chat", ({ player, text, mine }) => `${player.name}${text}${mine ? 1 : 0}`);
  wb.on("chatfocus", (on) => wb.send("typing", on === true));
  wb.chat.setKey("Enter");
  wb.chat.setKey(undefined, () => wb.chat.close());
  wb.on("chatopen", (opened) => (opened ? wb.chat.close() : wb.chat.open()));
  wb.on("insets", ({ top, bottom }) => top + bottom + wb.insets.bottom);
  wb.setFullscreen();
  wb.setFullscreen(!wb.fullscreen);
  wb.on("canstop", (can) => { const stoppable: boolean = can && wb.canStop && wb.stop(); return stoppable; });
  wb.on("safe", ({ top, right, bottom, left, bars }) => top + right + bottom + left - bars.top - bars.bottom + wb.safe.bars.bottom);
  const said: "sent" | "slow" | "refused" = await wb.chat.send("on my way");
  if (said === "sent" && wb.chat.opened) wb.chat.close();
  if (wb.chat.available && !wb.chat.focused && !wb.chat.focus()) wb.chat.blur();
  wb.on("keys", (keys) => Object.keys(keys).length);
  wb.on("event", (name, data) => `${name}${String(data)}`);
  wb.on("verdict", ({ typed, word, valid, categories }) => (valid ? `${typed}${word}${categories.map((id) => wb.categoryName(id)).join(",")}` : ""));
  wb.on("options", (next, previous) => {
    const level: "easy" | "hard" = next.level;
    return previous === null || previous.rounds !== next.rounds ? `${level}${next.rounds}${next.timer}` : "";
  });
  const solved: boolean = wb.solves("WALKING", "ALK") && wb.solves("WALKING", "WAL", "starts") && wb.solves("WALKING", "ING", "ends");
  const tiles: string[] = wb.letters(wb.spell("ALK") + wb.spell("alk", "tr-TR"));
  const dir: "ltr" | "rtl" = wb.direction();
  const named = `${wb.languageName("fr-FR")}${wb.direction("ar-SA")}${dir}${solved}${tiles.length}${checks.length}`;
  wb.once("start", () => {});
  wb.event<{ word: string }>("nope", ({ word }) => word.length);
  wb.send("aim", { x: 1 });
  wb.submit("WORD");
  wb.submit("WORD", { aim: 2 });
  wb.playSound("explosion");
  wb.playSound("valley_step_a", { volume: 0.5, rate: 1.05 });
  wb.playSound("sounds/fuse.mp3", { pan: -0.4 });
  wb.stopSound("sounds/fuse.mp3");
  wb.playSound("music/win.ogg", { music: true });
  wb.playLoop("music/theme.ogg", { music: wb.masterVolume ? wb.musicVolume / wb.masterVolume : 0, fade: 300 });
  wb.playLoop("CLOCK");
  wb.stopLoop("clock");
  wb.setButtons([
    { id: "sound", label: "Sound", icon: "icons/sound.svg", on: true, onClick: (on) => on === true },
    { id: "view", label: "View", icon: "HD", menu: [{ id: "grid", label: "Grid", on: false, onClick: (on) => on === false }, { id: "reset", label: "Reset", danger: true, onClick: () => {} }] },
  ]);
  // @ts-expect-error
  wb.setButtons([{ id: "bare", label: "No icon" }]);
  // @ts-expect-error
  wb.setButtons([{ id: "both", label: "Both", icon: "B", on: true, menu: [] }]);
  wb.setButtons([]);
  await wb.alert("Round over");
  const leave: boolean = await wb.confirm({ title: "Leave", text: "Leave the match?", confirm: "Leave", danger: true });
  const duel: boolean | null = await wb.ask({ text: "Duel?", from: "s1", accept: "Fight", timeout: 10000 });
  const one: string | null = await wb.pick({ title: "Pick a power", items: [{ id: "freeze", label: "Freeze", detail: "Stops the clock", icon: "icons/ice.svg" }, { id: "skip", label: "Skip", icon: "S", on: true }] });
  const many: string[] | null = await wb.pick({ text: "Take which?", multiple: true, confirm: "Take", items: [{ id: "a", label: "A" }] });
  // @ts-expect-error
  await wb.confirm({ title: "No text" });
  // @ts-expect-error
  await wb.pick({ items: [{ id: "x", label: "X" }], confirm: "Only with multiple" });
  const either: string | string[] | null = await wb.pick({ multiple: many !== null, items: [{ id: "b", label: "B" }] });
  wb.closePopup();
  const url: string | null = await wb.avatar(ready.me?.sid ?? "");
  offState();
  return (wb.state?.endsAt ?? 0) - wb.now() + wb.volume + (url ? 1 : 0) + (wb.player("s1")?.name.length ?? 0) + (wb.keys[" "]?.length ?? 0) + window.wb.language.length + wb.options.rounds + named.length + (leave ? 1 : 0) + (duel ? 1 : 0) + (one?.length ?? 0) + (many?.length ?? 0) + (either?.length ?? 0);
}

export async function wordbombFile(): Promise<number> {
  const file: ArrayBuffer = await wb.asset("bean");
  const look: string = wb.me?.look ?? "";
  return file.byteLength + look.length;
}

export function explicitClient(game: Wb<{ round: number }>): number {
  return (game.state?.round ?? 0) + Object.keys(game.options).length;
}

export function explicitOptions(game: Wb<{ round: number }, { hand: string[] }, { speed: "slow" | "fast" }>): string {
  game.on("options", (next) => next.speed.length);
  return game.options.speed;
}
