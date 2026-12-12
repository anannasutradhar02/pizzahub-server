import { Router } from "express";
import { getDB } from "../config/db.js";

const router = Router();

router.get("/", async (req, res, next) => {
  try {
    await getDB().command({ ping: 1 });
    res.status(200).json({
      ok: true,
      service: "pizzahub-server",
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
});

export default router;