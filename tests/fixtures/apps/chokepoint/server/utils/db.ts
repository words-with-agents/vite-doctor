// @ts-nocheck
import { connect } from "fake-db";

export const db = connect({ tenant: "current" });
