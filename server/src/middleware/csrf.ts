import type { NextFunction, Request, Response } from "express";

export const mutationMethods = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export const rejectCrossSiteMutations = (allowedOrigins: string[]) => {
    return (req: Request, res: Response, next: NextFunction) => {
        if (!mutationMethods.has(req.method) || process.env.NODE_ENV !== "production") {
            return next();
        }

        const origin = req.get("origin");
        const referer = req.get("referer");
        let sourceOrigin = origin;

        if (!sourceOrigin && referer) {
            try {
                sourceOrigin = new URL(referer).origin;
            } catch {
                sourceOrigin = undefined;
            }
        }

        if (!sourceOrigin || !allowedOrigins.includes(sourceOrigin)) {
            return res.status(403).json({ message: "Cross-site requests are not allowed" });
        }

        next();
    };
};
