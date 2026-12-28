import { rename } from "node:fs/promises";

export async function move(from: string, to: string): Promise<void> {
  for (let left = 20; ; left--) {
    try {
      return await rename(from, to);
    } catch (e) {
      if (!left) throw e;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}
