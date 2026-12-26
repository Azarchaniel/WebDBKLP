import type { IUser } from "../type";

// Rebuild from scalar fields even when restoring profiles saved by older clients.
export function saveSessionProfile({ _id, firstName, lastName, role }: IUser): IUser {
    if (typeof _id !== "string" || typeof lastName !== "string" ||
        (firstName !== undefined && typeof firstName !== "string") ||
        (role !== "user" && role !== "guest")) {
        throw new Error("Invalid session profile");
    }
    const profile = { _id, firstName, lastName, role };
    localStorage.setItem("user", JSON.stringify(profile));
    return profile;
}
