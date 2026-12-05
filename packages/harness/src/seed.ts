import { randomUUID } from "node:crypto";
import { SqliteDatabase } from "@muddown/server/db";
import { CLASS_STATS } from "@muddown/shared";
import type { CharacterClass, EquipSlot } from "@muddown/shared";
import { HarnessError } from "./launcher.js";

export interface SeedCharacterInput {
  name: string;
  characterClass?: CharacterClass;
  currentRoom?: string;
  inventory?: string[];
  equipped?: Partial<Record<EquipSlot, string | null>>;
  hp?: number;
  maxHp?: number;
  xp?: number;
}

export interface SeededCharacter {
  accountId: string;
  characterId: string;
  sessionToken: string;
  name: string;
}

const SESSION_LIFETIME_MS = 60 * 60 * 1000;

export function seedCharacter(dbPath: string, input: SeedCharacterInput): SeededCharacter {
  const characterClass = input.characterClass ?? "warrior";
  const stats = CLASS_STATS[characterClass];
  const now = new Date();
  const iso = now.toISOString();
  const accountId = randomUUID();
  const characterId = randomUUID();
  const sessionToken = randomUUID();

  const db = new SqliteDatabase(dbPath);
  try {
    if (db.getCharacterByName(input.name) !== undefined) {
      throw new HarnessError(`character name ${input.name} already seeded`);
    }
    db.createAccount({
      id: accountId,
      displayName: input.name,
      displayNameOverridden: false,
      createdAt: iso,
      updatedAt: iso,
    });
    db.createCharacter({
      id: characterId,
      accountId,
      name: input.name,
      characterClass,
      currentRoom: input.currentRoom ?? "town-square",
      inventory: input.inventory ?? [],
      equipped: {
        weapon: input.equipped?.weapon ?? null,
        armor: input.equipped?.armor ?? null,
        accessory: input.equipped?.accessory ?? null,
      },
      hp: input.hp ?? stats.hp,
      maxHp: input.maxHp ?? stats.maxHp,
      xp: input.xp ?? 0,
      createdAt: iso,
      updatedAt: iso,
    });
    db.createSession({
      token: sessionToken,
      accountId,
      activeCharacterId: characterId,
      expiresAt: new Date(now.getTime() + SESSION_LIFETIME_MS).toISOString(),
    });
  } finally {
    db.close();
  }
  return { accountId, characterId, sessionToken, name: input.name };
}
