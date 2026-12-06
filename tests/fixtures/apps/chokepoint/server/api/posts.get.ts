// @ts-nocheck
import { db } from "../utils/db";

export default defineEventHandler(() => db.select("posts"));
