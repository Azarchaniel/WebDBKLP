import { model, Schema } from "mongoose";
import { IUser } from "../types";

const userSchema: Schema = new Schema({
    firstName: { type: String, required: false },
    lastName: { type: String },
    email: { type: String, required: true, unique: true },
    hashedPassword: { type: String, select: false },
    deletedAt: { type: Date, default: null, required: false },
    role: { type: String, enum: ['user', 'guest'], default: 'user', required: false },
    refreshTokens: { type: [String], default: [], select: false },
}, { timestamps: true });

export default model<IUser>('User', userSchema);