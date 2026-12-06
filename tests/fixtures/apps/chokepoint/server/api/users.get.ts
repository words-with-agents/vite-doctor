// @ts-nocheck
import { connect } from "fake-db";

export default defineEventHandler(() => connect().select("users"));
