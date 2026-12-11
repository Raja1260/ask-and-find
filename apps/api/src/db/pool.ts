import pg from "pg";
import pgvector from "pgvector/pg";
import { env } from "../config/env.js";

export const pool = new pg.Pool({ connectionString: env.DATABASE_URL });

pool.on("connect", async (client) => {
  await pgvector.registerTypes(client);
});
