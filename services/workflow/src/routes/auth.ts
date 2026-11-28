// POST /auth/demo-login {userId}: log in as one of the seeded demo users and get a JWT back.
// Demo only: there is no password. Send the token as "Authorization: Bearer <token>".
import { Router } from 'express';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { HttpError } from '@skillpass/shared';
import { signToken } from '../auth';
import { db } from '../db/client';
import { users } from '../db/schema';

export const authRouter = Router();

authRouter.post('/auth/demo-login', async (req, res) => {
  const { userId } = z.object({ userId: z.string().min(1) }).parse(req.body);

  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user) throw new HttpError(404, 'Unknown demo user');

  const authUser = { id: user.id, name: user.name, role: user.role, district: user.district, centreId: user.centreId };
  res.json({ token: signToken(authUser), user: authUser });
});
