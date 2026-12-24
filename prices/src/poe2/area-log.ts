/** Where the player is, from the area lines of the game's own log file. Nothing else in the file (chat, whispers) is kept. */
import { open, stat } from 'node:fs/promises';

const AREA = /^\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d .*\] Generating level \d+ area "(\w+)"/;
/** The area with the Well of Souls. */
export const WELL_AREA = 'Abyss_Hub';
const FIRST_READ = 8 * 1024 * 1024;

export class AreaLog {
  /** Where the player is now, by the game's own name. */
  area: string | null = null;
  private offset = -1;
  private rest = '';
  constructor(readonly path: string) {}

  async poll(): Promise<void> {
    const { size } = await stat(this.path);
    // Starts over when the game or the user emptied the file.
    if (this.offset < 0 || size < this.offset) { this.offset = Math.max(0, size - FIRST_READ); this.rest = ''; }
    if (size === this.offset) return;
    const file = await open(this.path, 'r');
    try {
      const buffer = Buffer.alloc(size - this.offset), { bytesRead } = await file.read(buffer, 0, buffer.length, this.offset);
      this.offset += bytesRead;
      // Area lines are plain ASCII; latin1 never breaks at a split character.
      const lines = (this.rest + buffer.toString('latin1', 0, bytesRead)).split('\n');
      this.rest = lines.pop()!;
      for (const line of lines) this.area = AREA.exec(line)?.[1] ?? this.area;
    } finally { await file.close(); }
  }
}
