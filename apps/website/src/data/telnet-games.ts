export interface TelnetGame {
  id: string;
  name: string;
  url: string;
  description: string;
  website: string;
  encoding?: "utf-8" | "latin1";
}

export const TELNET_GAMES: readonly TelnetGame[] = [];
