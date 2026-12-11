import { Prisma, PrismaClient } from "@prisma/client";
import {
  Prisma as LocalPrisma,
  PrismaClient as LocalPrismaClient,
} from "@/prisma/generated/local";

declare global {
  var prisma: PrismaClient | undefined;
  var localAuthPrisma: LocalPrismaClient | undefined;
}

function getPrimaryPrisma(): PrismaClient {
  if (!global.prisma) {
    global.prisma = new PrismaClient();
  }
  return global.prisma;
}

function getLocalPrisma(): LocalPrismaClient {
  if (!global.localAuthPrisma) {
    global.localAuthPrisma = new LocalPrismaClient();
  }
  return global.localAuthPrisma;
}

export type AuthDatabase = "primary" | "local";

export async function getAuthDatabase(): Promise<AuthDatabase> {
  if (process.env.NODE_ENV === "production") return "primary";

  try {
    await getPrimaryPrisma().$connect();
    return "primary";
  } catch (error) {
    if (!isDatabaseUnavailable(error)) throw error;
    console.warn(
      "Primary database is unavailable; using the local authentication database.",
      error,
    );
    await getLocalPrisma().$connect();
    return "local";
  }
}

export async function getSessionDatabase(
  database: AuthDatabase,
): Promise<AuthDatabase> {
  if (database === "local") {
    await getLocalPrisma().$connect();
  } else {
    await getPrimaryPrisma().$connect();
  }
  return database;
}

export function findAuthUser(database: AuthDatabase, email: string) {
  if (database === "local") {
    return getLocalPrisma().user.findUnique({ where: { email } });
  }
  return getPrimaryPrisma().user.findUnique({ where: { email } });
}

export function createAuthUser(
  database: AuthDatabase,
  data: { name: string | null; email: string; password: string },
) {
  if (database === "local") {
    return getLocalPrisma().user.create({ data });
  }
  return getPrimaryPrisma().user.create({ data });
}

export function recordFailedLoginAttempt(
  database: AuthDatabase,
  data: { email: string; userId: number },
) {
  if (database === "local") {
    return getLocalPrisma().failedLoginAttempt.create({ data });
  }
  return getPrimaryPrisma().failedLoginAttempt.create({ data });
}

export function recordLogin(database: AuthDatabase, userId: number) {
  if (database === "local") {
    return getLocalPrisma().loginHistory.create({ data: { userId } });
  }
  return getPrimaryPrisma().loginHistory.create({ data: { userId } });
}

export function findUserDays(database: AuthDatabase, userId: number) {
  if (database === "local") {
    return getLocalPrisma().day.findMany({
      where: { userId },
      include: { habits: true },
    });
  }
  return getPrimaryPrisma().day.findMany({
    where: { userId },
    include: { habits: true },
  });
}

type DaySaveInput = {
  id?: string;
  habits?: {
    id?: number | string;
    name?: string;
    timeLabel?: string;
    timeMins?: number;
    y?: number;
    completed?: boolean;
  }[];
};

export async function saveUserDays(
  database: AuthDatabase,
  userId: number,
  incoming: DaySaveInput[],
) {
  if (database === "local") {
    const tx: LocalPrisma.PrismaPromise<unknown>[] = [];
    for (const day of incoming) {
      if (!day.id) continue;
      const dayId = day.id;
      tx.push(
        getLocalPrisma().day.upsert({
          where: { id: dayId },
          update: { userId },
          create: { id: dayId, userId },
        }),
        getLocalPrisma().habit.deleteMany({ where: { dayId } }),
      );
      if (Array.isArray(day.habits) && day.habits.length > 0) {
        const habitIds = new Set<number>();
        for (const habit of day.habits) {
          const id = Number(habit.id) || 0;
          if (habitIds.has(id)) continue;
          habitIds.add(id);
          tx.push(
            getLocalPrisma().habit.create({
              data: {
                id,
                dayId,
                name: habit.name || "",
                timeLabel: habit.timeLabel || "00:00",
                timeMins: Number(habit.timeMins) || 0,
                y: Number(habit.y) || 50,
                completed: Boolean(habit.completed),
              },
            }),
          );
        }
      }
    }
    await getLocalPrisma().$transaction(tx);
    return;
  }

  const tx: Prisma.PrismaPromise<unknown>[] = [];
  for (const day of incoming) {
    if (!day.id) continue;
    const dayId = day.id;
    tx.push(
      getPrimaryPrisma().day.upsert({
        where: { id: dayId },
        update: { userId },
        create: { id: dayId, userId },
      }),
      getPrimaryPrisma().habit.deleteMany({ where: { dayId } }),
    );
    if (Array.isArray(day.habits) && day.habits.length > 0) {
      const habits = day.habits.map((habit) => ({
        id: Number(habit.id) || 0,
        dayId,
        name: habit.name || "",
        timeLabel: habit.timeLabel || "00:00",
        timeMins: Number(habit.timeMins) || 0,
        y: Number(habit.y) || 50,
        completed: Boolean(habit.completed),
      }));
      tx.push(
        getPrimaryPrisma().habit.createMany({
          data: habits,
          skipDuplicates: true,
        }),
      );
    }
  }
  await getPrimaryPrisma().$transaction(tx);
}

function isDatabaseUnavailable(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;

  if (
    "errorCode" in error &&
    ["P1001", "P1002", "P1017", "P2024"].includes(String(error.errorCode))
  ) {
    return true;
  }

  return (
    error instanceof Error &&
    error.name === "PrismaClientInitializationError" &&
    /Environment variable not found|Can't reach database server|Timed out fetching a new connection|server has closed the connection/i.test(
      error.message,
    )
  );
}

export default getPrimaryPrisma;
