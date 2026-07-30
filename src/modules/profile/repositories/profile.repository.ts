import { eq, sql } from "drizzle-orm";
import { db, type Executor } from "../../../db";
import { masterTier, recipe, recipeLike, users } from "../../../db/schema";

export type MeRow = {
  user: typeof users.$inferSelect;
  tier: { tierId: number; name: string; minPoints: number } | null;
  totalLikesReceived: number;
};

export class ProfileRepository {
  /** User + tier (with min_points) + likes received across own recipes (ADR-012).
   *  Self-likes are excluded here for the same reason they earn no points. */
  async findMe(userId: number, executor: Executor = db): Promise<MeRow | null> {
    const [row] = await executor
      .select({
        user: users,
        tierId: masterTier.tierId,
        tierName: masterTier.name,
        tierMinPoints: masterTier.minPoints,
        totalLikesReceived:
          sql<number>`(select count(*) from ${recipeLike} rl join ${recipe} r on r.recipe_id = rl.recipe_id where r.user_id = ${userId} and rl.user_id <> r.user_id)`.mapWith(
            Number,
          ),
      })
      .from(users)
      .leftJoin(masterTier, eq(users.tierId, masterTier.tierId))
      .where(eq(users.userId, userId))
      .limit(1);
    if (!row) return null;
    return {
      user: row.user,
      tier:
        row.tierId != null && row.tierName != null && row.tierMinPoints != null
          ? { tierId: row.tierId, name: row.tierName, minPoints: row.tierMinPoints }
          : null,
      totalLikesReceived: row.totalLikesReceived,
    };
  }

  async updateProfile(
    userId: number,
    patch: { displayName?: string; passwordHash?: string },
    executor: Executor = db,
  ): Promise<void> {
    await executor.update(users).set(patch).where(eq(users.userId, userId));
  }

  async updateAvatarPath(
    userId: number,
    profilePicturePath: string,
    executor: Executor = db,
  ): Promise<void> {
    await executor
      .update(users)
      .set({ profilePicturePath })
      .where(eq(users.userId, userId));
  }
}

export const profileRepository = new ProfileRepository();
