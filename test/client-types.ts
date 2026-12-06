/// <reference path="../wordbomb.d.ts" />

interface BoardState {
  board: string[];
  endsAt: number;
}

interface SeatView {
  secret: string;
}

declare global {
  interface WbTypes {
    state: BoardState;
    view: SeatView;
  }
}

export async function typedClient(): Promise<number> {
  const ready = await wb.ready;
  const offState = wb.on("state", (next, previous) => {
    if (next && next.board !== previous?.board) next.board.join("");
  });
  wb.on("view", (view) => view?.secret.toUpperCase());
  wb.on("players", (players) => players.map((p) => p.sid));
  wb.on("host", (online) => online === true);
  wb.on("volume", (volume) => volume * 2);
  wb.on("event", (name, data) => `${name}${String(data)}`);
  wb.once("start", () => {});
  wb.event<{ word: string }>("nope", ({ word }) => word.length);
  wb.send("aim", { x: 1 });
  wb.submit("WORD");
  const url: string | null = await wb.avatar(ready.me?.sid ?? "");
  offState();
  return (wb.state?.endsAt ?? 0) - wb.now() + wb.volume + (url ? 1 : 0) + (wb.player("s1")?.name.length ?? 0) + window.wb.language.length;
}

export function explicitClient(game: Wb<{ round: number }>): number {
  return game.state?.round ?? 0;
}
