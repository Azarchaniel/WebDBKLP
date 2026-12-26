import { Response, Request } from 'express';
import { CustomJwtPayload, IUser } from '../types';
import User from '../models/user';
import { optionFetchAllExceptDeleted } from '../utils/constants';
import { sortByParam } from "../utils/utils";
import bcrypt from "bcrypt";
import jwt from 'jsonwebtoken';

const getAllUsers = async (_: Request, res: Response): Promise<void> => {
    try {
        const users: IUser[] = await User.find(optionFetchAllExceptDeleted)
            .select("firstName lastName email role deletedAt")

        res.status(200).json({ users: sortByParam(users, "firstName") })
    } catch (error) {
        res.status(500);
        throw error
    }
}

const getUser = async (req: Request, res: Response): Promise<void> => {
    try {
        const user: IUser | null = await User.findById(req.params.id)
            .select("firstName lastName email role deletedAt");
        res.status(200).json({ user: user })
    } catch (err) {
        throw err;
    }
}

const loginUser = async (req: Request, res: Response): Promise<Response> => {
    // https://jsfiddle.net/Azarchaniel/4gvexLyt/7/ - to create or verify pass
    const { email, password } = req.body.params;

    if (!email || !password) {
        console.error(`All fields are required! Email: ${email}`);
        return res.status(403).json({ message: 'All fields are required' })
    }

    if (!process.env.SECRET_KEY || !process.env.REFRESH_TOKEN_SECRET) {
        console.error("Secret key not found");
        return res.status(500).json({ message: 'An internal server issue occurred, try again later' });
    }

    const user = await User.findOne({ email }, "+hashedPassword");

    if (!user) {
        console.error("User not found", email);
        return res.status(403).json({ message: "Auth has failed" });
    }

    const passwordMatch = await bcrypt.compare(password, user?.hashedPassword);

    if (!passwordMatch) {
        console.error("Passwords do not match");
        return res.status(403).json({ error: 'Authentication failed' });
    }

    const token = jwt.sign({ userId: user._id, email: user.email, role: user.role ?? 'user' }, `${process.env.SECRET_KEY}`, {
        expiresIn: '3h',
    });

    const newRefreshToken = jwt.sign(
        { userId: user._id },
        `${process.env.REFRESH_TOKEN_SECRET}`!,
        { expiresIn: '7d' } // Long-lived
    );

    // Persist refresh token in DB
    await User.updateOne({ _id: user._id }, { $push: { refreshTokens: newRefreshToken } });

    const tokenExpiresAt = Math.floor(Date.now() / 1000) + 3 * 60 * 60;

    res.cookie("token", token, {
        httpOnly: true,
        secure: true,
        sameSite: "none",
        maxAge: 3 * 60 * 60 * 1000,
    });

    res.cookie("refreshToken", newRefreshToken, {
        httpOnly: true,
        secure: true,
        sameSite: "none",
        maxAge: 7 * 24 * 60 * 60 * 1000,
    });

    const { _id, firstName, lastName, role } = user;
    return res.status(200).json({
        user: { _id, firstName: firstName ?? "", lastName: lastName ?? "", role: role ?? "user" },
        tokenExpiresAt
    });
}

const handleRefreshToken = async (req: Request, res: Response): Promise<Response> => {
    const refreshTokenValue: string | undefined = req.cookies?.refreshToken;

    if (!refreshTokenValue) {
        return res.status(400).json({ message: 'Refresh token is required' });
    }

    if (!process.env.SECRET_KEY || !process.env.REFRESH_TOKEN_SECRET) {
        console.error("Refresh or secret key not found");
        return res.status(500).json({ message: 'An internal server issue occurred, try again later' });
    }

    try {
        // Verify the refresh token signature and expiry
        const decoded = jwt.verify(refreshTokenValue, `${process.env.REFRESH_TOKEN_SECRET}`) as CustomJwtPayload;

        // Check token is still stored (not revoked/logged out)
        const user = await User.findOne({ _id: decoded.userId, refreshTokens: refreshTokenValue });
        if (!user) {
            await User.updateOne({ refreshTokens: refreshTokenValue }, { $pull: { refreshTokens: refreshTokenValue } });
            res.clearCookie("token", { httpOnly: true, secure: true, sameSite: "none" });
            res.clearCookie("refreshToken", { httpOnly: true, secure: true, sameSite: "none" });
            return res.status(401).json({ message: 'Invalid refresh token' });
        }

        // Issue a new access token only (do not issue a new refresh token)
        const newAccessToken = jwt.sign(
            { userId: decoded.userId },
            `${process.env.SECRET_KEY}`,
            { expiresIn: '15m' }
        );

        const tokenExpiresAt = Math.floor(Date.now() / 1000) + 15 * 60;

        res.cookie("token", newAccessToken, {
            httpOnly: true,
            secure: true,
            sameSite: "none",
            maxAge: 15 * 60 * 1000,
        });

        return res.status(200).json({ tokenExpiresAt });
    } catch (error) {
        // Remove invalid/expired token from DB
        await User.updateOne({ refreshTokens: refreshTokenValue }, { $pull: { refreshTokens: refreshTokenValue } });
        res.clearCookie("token", { httpOnly: true, secure: true, sameSite: "none" });
        res.clearCookie("refreshToken", { httpOnly: true, secure: true, sameSite: "none" });
        console.error("Error while refreshing token", error);
        return res.status(401).json({ message: 'Invalid refresh token' });
    }
}

const logoutUser = async (req: Request, res: Response): Promise<Response> => {
    const refreshTokenValue: string | undefined = req.cookies?.refreshToken;
    if (refreshTokenValue) {
        await User.updateOne({ refreshTokens: refreshTokenValue }, { $pull: { refreshTokens: refreshTokenValue } });
    }
    res.clearCookie("token", { httpOnly: true, secure: true, sameSite: "none" });
    res.clearCookie("refreshToken", { httpOnly: true, secure: true, sameSite: "none" });
    return res.status(200).json({ message: 'Logged out' });
}

const loginGuest = (_: Request, res: Response): Response => {
    if (!process.env.SECRET_KEY) {
        console.error("Secret key not found");
        return res.status(500).json({ message: 'An internal server issue occurred, try again later' });
    }

    const token = jwt.sign(
        { userId: 'guest', email: 'guest', role: 'guest' },
        `${process.env.SECRET_KEY}`,
        { expiresIn: '24h' }
    );

    const tokenExpiresAt = Math.floor(Date.now() / 1000) + 24 * 60 * 60;

    res.cookie("token", token, {
        httpOnly: true,
        secure: true,
        sameSite: "none",
        maxAge: 24 * 60 * 60 * 1000,
    });

    const guestUser = { _id: 'guest', firstName: 'Guest', lastName: '', email: 'guest', role: 'guest' };

    return res.status(200).json({ tokenExpiresAt, user: guestUser });
}

export { getAllUsers, getUser, loginUser, loginGuest, handleRefreshToken as refreshToken, logoutUser };
