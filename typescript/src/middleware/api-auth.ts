import { createHash, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

export function requireApiToken(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const token = process.env["GH_CE_API_TOKEN"];
  if (!token || !token.trim()) {
    if (process.env["NODE_ENV"] === "development" || process.env["NODE_ENV"] === "test") {
      next();
      return;
    }
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const authorizationHeaders = req.rawHeaders.filter(
    (_value, index) =>
      index % 2 === 0 && req.rawHeaders[index]?.toLowerCase() === "authorization",
  );
  const parts = (req.headers.authorization ?? "").split(" ");
  if (
    authorizationHeaders.length !== 1 ||
    parts.length !== 2 ||
    parts[0]?.toLowerCase() !== "bearer" ||
    !parts[1] ||
    /\s/.test(parts[1])
  ) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const expected = createHash("sha256").update(token).digest();
  const supplied = createHash("sha256").update(parts[1]).digest();
  if (!timingSafeEqual(expected, supplied)) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  next();
}
