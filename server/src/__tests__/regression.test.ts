import test from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { Types } from "mongoose";
import type { Request, Response, NextFunction } from "express";
import bcrypt from "bcrypt";

import User from "../models/user";
import { getAllUsers, getUser, loginGuest, loginUser, logoutUser, refreshToken } from "../controllers/usersC";
import { getAllBooks, normalizeBook } from "../controllers/booksC";
import { blockGuest, userVerification } from "../middleware";
import { buildFilterQuery, buildPaginationPipeline, buildSearchQuery, fetchDataWithPagination, parseSorting } from "../utils/queryUtils";
import { sanitizeQuoteHtml } from "../utils/html";
import { rejectCrossSiteMutations } from "../middleware/csrf";
import Book from "../models/book";
import Autor from "../models/autor";

type MockResponse = Response & {
    statusCodeValue?: number;
    body?: unknown;
    cookiesSet: { name: string; value: string; options: Record<string, unknown> }[];
    cookiesCleared: { name: string; options: Record<string, unknown> }[];
};

const createResponse = (): MockResponse => {
    const res: any = {
        cookiesSet: [],
        cookiesCleared: [],
        status(code: number) {
            this.statusCodeValue = code;
            return this as MockResponse;
        },
        json(body: unknown) {
            this.body = body;
            return this as MockResponse;
        },
        cookie(name: string, value: string, options: Record<string, unknown> = {}) {
            this.cookiesSet?.push({ name, value, options });
            return this as MockResponse;
        },
        clearCookie(name: string, options: Record<string, unknown> = {}) {
            this.cookiesCleared?.push({ name, options });
            return this as MockResponse;
        },
        send(body: unknown) {
            this.body = body;
            return this as MockResponse;
        }
    };

    return res as MockResponse;
};

test("book save and update execute shared Mongoose middleware", async (t) => {
    const id = new Types.ObjectId();
    const insert = t.mock.method(Book.collection, "insertOne", async () => ({
        acknowledged: true,
        insertedId: id
    }));
    t.mock.method(Book.collection, "findOne", async () => ({ _id: id, title: "Original" }));
    const update = t.mock.method(Book.collection, "findOneAndUpdate", async () => ({
        _id: id,
        title: "Updated"
    }));

    const book = new Book({ _id: id, title: "Žltý" });
    await book.save();
    assert.equal(insert.mock.callCount(), 1);
    assert.equal(book.normalizedSearchField?.title, "Zlty");
    assert.ok(book.updatedAt instanceof Date);

    const result = await Book.findOneAndUpdate({ _id: id }, { title: "Updated" });
    assert.equal(result?.title, "Updated");
    assert.equal(update.mock.callCount(), 1);
    const updateDocument = update.mock.calls[0].arguments[1];
    assert.ok(updateDocument);
    assert.ok("$set" in updateDocument);
    assert.ok(updateDocument.$set?.updatedAt instanceof Date);
    assert.equal(updateDocument.$set?.normalizedSearchField.title, "Updated");
});

test("author save and update execute full-name and normalization middleware", async (t) => {
    const id = new Types.ObjectId();
    t.mock.method(Autor.collection, "insertOne", async () => ({
        acknowledged: true,
        insertedId: id
    }));
    t.mock.method(Autor.collection, "findOne", async () => ({
        _id: id,
        firstName: "Ján",
        lastName: "Novák"
    }));
    const update = t.mock.method(Autor.collection, "findOneAndUpdate", async () => ({
        _id: id,
        firstName: "Ján",
        lastName: "Novák"
    }));

    const autor = new Autor({ _id: id, firstName: "Ján", lastName: "Novák" });
    await autor.save();
    assert.equal(autor.fullName, "Novák, Ján");
    assert.equal(autor.normalizedSearchField?.firstName, "Jan");

    await Autor.findOneAndUpdate({ _id: id }, { note: "updated" });
    assert.equal(update.mock.callCount(), 1);
    const updateDocument = update.mock.calls[0].arguments[1];
    assert.ok(updateDocument);
    assert.ok("$set" in updateDocument);
    assert.equal(updateDocument.$set?.fullName, "Novák, Ján");
    assert.equal(updateDocument.$set?.normalizedSearchField.firstName, "Jan");
});

test("auth refresh issues a short-lived access token cookie", async (t) => {
    process.env.SECRET_KEY = "test-access-secret";
    process.env.REFRESH_TOKEN_SECRET = "test-refresh-secret";

    const userId = new Types.ObjectId().toString();
    const storedRefreshToken = jwt.sign({ userId }, process.env.REFRESH_TOKEN_SECRET, { expiresIn: "3d" });
    const originalFindOne = (User as any).findOne;

    t.after(() => {
        (User as any).findOne = originalFindOne;
    });

    (User as any).findOne = async (query: Record<string, unknown>) => {
        assert.equal(query._id, userId);
        assert.equal(query.refreshTokens, storedRefreshToken);
        return { _id: userId };
    };

    const req = { cookies: { refreshToken: storedRefreshToken } } as unknown as Request;
    const res = createResponse();

    await refreshToken(req, res);

    assert.equal(res.statusCodeValue, 200);
    assert.equal(typeof (res.body as { tokenExpiresAt: number }).tokenExpiresAt, "number");
    const tokenCookie = res.cookiesSet.find(cookie => cookie.name === "token");
    assert.ok(tokenCookie);
    assert.equal(tokenCookie.options.httpOnly, true);
    assert.equal(tokenCookie.options.secure, true);
    assert.equal(tokenCookie.options.sameSite, "none");
    assert.equal(tokenCookie.options.maxAge, 15 * 60 * 1000);

    const decoded = jwt.verify(tokenCookie.value, process.env.SECRET_KEY) as jwt.JwtPayload;
    assert.equal(decoded.userId, userId);
});

test("guest write requests are blocked before mutating handlers run", () => {
    process.env.SECRET_KEY = "test-access-secret";

    const guestToken = jwt.sign(
        { userId: "guest", email: "guest", role: "guest" },
        process.env.SECRET_KEY,
        { expiresIn: "24h" }
    );
    const req = { headers: { authorization: `Bearer ${guestToken}` }, cookies: {} } as unknown as Request;
    const res = createResponse();
    let nextCalled = false;
    const next: NextFunction = () => {
        nextCalled = true;
    };

    blockGuest(req, res, next);

    assert.equal(nextCalled, false);
    assert.equal(res.statusCodeValue, 403);
    assert.deepEqual(res.body, { message: "Guest users cannot modify data" });
});

test("book CRUD normalization keeps form payloads in database shape", () => {
    const authorId = new Types.ObjectId().toString();
    const ownerId = new Types.ObjectId().toString();
    const readerId = new Types.ObjectId().toString();

    const normalized = normalizeBook({
        autor: [{ _id: authorId }],
        editor: [],
        translator: [],
        ilustrator: [],
        readBy: [{ _id: readerId }],
        owner: [{ _id: ownerId }],
        title: "Regression Book",
        published: {
            publisher: "Publisher",
            year: 2024,
            country: [{ key: "SK", value: "Slovakia" }]
        },
        location: {
            city: [{ key: "ba", value: "Bratislava" }],
            shelf: "A1"
        },
        language: [{ key: "sk", value: "Slovak" }],
        numberOfPages: "321",
        dimensions: {
            height: "20,5",
            width: "13.2",
            thickness: "",
            weight: "450"
        },
        exLibris: "Y"
    });

    assert.deepEqual(normalized.autor, [authorId]);
    assert.deepEqual(normalized.owner, [ownerId]);
    assert.deepEqual(normalized.readBy, [readerId]);
    assert.equal(normalized.published?.country, "SK");
    assert.equal(normalized.location?.city, "Bratislava");
    assert.deepEqual(normalized.language, ["sk"]);
    assert.equal(normalized.numberOfPages, 321);
    assert.equal(normalized.dimensions?.height?.toString(), "20.5");
    assert.equal(normalized.dimensions?.width?.toString(), "13.2");
    assert.equal(normalized.dimensions?.thickness, undefined);
    assert.equal(normalized.dimensions?.weight?.toString(), "450");
});

test("pagination and filter query helpers build expected aggregation input", () => {
    const ownerId = new Types.ObjectId().toString();
    const pipeline = buildPaginationPipeline(3, 25, { title: 1 });
    assert.deepEqual(pipeline, [
        { $sort: { title: 1 } },
        { $skip: 50 },
        { $limit: 25 }
    ]);

    const query = buildFilterQuery([
        { id: "owner", value: [ownerId, "sci-fi"] },
        { id: "exLibris", value: "Y" },
        { id: "createdAt", value: "2026-07-14", operator: "=" },
        { id: "dimensions.height", value: "20", operator: ">" }
    ]);

    assert.equal(query.exLibris, true);
    assert.equal(query.owner.$in[0].toString(), ownerId);
    assert.equal(query.owner.$in[1], "scifi");
    assert.equal(query["dimensions.height"].$gt, 20);
    assert.equal(query.createdAt.$gte.getHours(), 0);
    assert.equal(query.createdAt.$gte.getMinutes(), 0);
    assert.equal(query.createdAt.$lte.getHours(), 23);
    assert.equal(query.createdAt.$lte.getMinutes(), 59);
});
test("guest login returns guest identity and a signed access cookie", () => {
    process.env.SECRET_KEY = "test-access-secret";
    const res = createResponse();

    loginGuest({} as Request, res);

    assert.equal(res.statusCodeValue, 200);
    assert.equal((res.body as { user: { role: string } }).user.role, "guest");
    const tokenCookie = res.cookiesSet.find(cookie => cookie.name === "token");
    assert.ok(tokenCookie);
    assert.equal(tokenCookie.options.httpOnly, true);
    assert.equal(tokenCookie.options.maxAge, 24 * 60 * 60 * 1000);

    const decoded = jwt.verify(tokenCookie.value, process.env.SECRET_KEY) as jwt.JwtPayload;
    assert.equal(decoded.userId, "guest");
    assert.equal(decoded.email, "guest");
    assert.equal(decoded.role, "guest");
});

test("authenticated user middleware accepts cookie token and exposes user data", () => {
    process.env.SECRET_KEY = "test-access-secret";
    const token = jwt.sign(
        { userId: "user-1", email: "user@example.test", role: "user" },
        process.env.SECRET_KEY,
        { expiresIn: "15m" }
    );
    const req = { cookies: { token }, headers: {} } as unknown as Request;
    const res = createResponse();
    let nextCalled = false;

    userVerification(req, res, () => {
        nextCalled = true;
    });

    assert.equal(nextCalled, true);
    assert.deepEqual((res as any).userData, { userId: "user-1", role: "user" });
});

test("guest blocking lets regular authenticated users continue", () => {
    process.env.SECRET_KEY = "test-access-secret";
    const userToken = jwt.sign(
        { userId: "user-1", email: "user@example.test", role: "user" },
        process.env.SECRET_KEY,
        { expiresIn: "15m" }
    );
    const req = { headers: { authorization: `Bearer ${userToken}` }, cookies: {} } as unknown as Request;
    const res = createResponse();
    let nextCalled = false;

    blockGuest(req, res, () => {
        nextCalled = true;
    });

    assert.equal(nextCalled, true);
    assert.equal(res.statusCodeValue, undefined);
});

test("search and sorting helpers normalize common table inputs", () => {
    const objectId = new Types.ObjectId().toString();
    const searchQuery = buildSearchQuery("Prilis zlutoucky kun", ["title", "note"]);
    assert.deepEqual(searchQuery, {
        $or: [
            { "normalizedSearchField.title": { $regex: "Prilis\\s+zlutoucky\\s+kun", $options: "i" } },
            { "normalizedSearchField.note": { $regex: "Prilis\\s+zlutoucky\\s+kun", $options: "i" } }
        ]
    });

    const idSearchQuery = buildSearchQuery(objectId, ["title"]);
    assert.equal(idSearchQuery.$or[1]._id.toString(), objectId);
    assert.deepEqual(parseSorting([{ id: "height", desc: true }, { id: "title", desc: false }]), {
        "dimensions.height": -1,
        title: 1
    });
});

test("fetchDataWithPagination builds one faceted aggregation for rows and count", async () => {
    const aggregateCalls: any[][] = [];
    let collationOptions: unknown;
    const latestUpdate = new Date("2026-07-14T10:00:00.000Z");

    const model = {
        findOne() {
            return {
                sort() { return this; },
                select() { return this; },
                lean: async () => ({ updatedAt: latestUpdate })
            };
        },
        aggregate(pipeline: any[]) {
            aggregateCalls.push(pipeline);
            return {
                collation: async (options: unknown) => {
                    collationOptions = options;
                    return [{ data: [{ title: "Book A" }], count: [{ count: 1 }] }];
                }
            };
        }
    };

    const result = await fetchDataWithPagination(
        model,
        {
            page: 2,
            pageSize: 25,
            search: "Book",
            sorting: [{ id: "title", desc: false }],
            searchFields: ["title"],
            filters: [{ id: "exLibris", value: "Y" }]
        }
    );

    assert.deepEqual(result, {
        data: [{ title: "Book A" }],
        count: 1,
        latestUpdate
    });
    assert.equal(aggregateCalls.length, 1);
    assert.deepEqual(aggregateCalls[0][0].$match.exLibris, true);
    assert.deepEqual(aggregateCalls[0][1], {
        $facet: {
            data: [{ $sort: { title: 1 } }, { $skip: 25 }, { $limit: 25 }],
            count: [{ $count: "count" }]
        }
    });
    assert.deepEqual(collationOptions, { locale: "cs", strength: 2, numericOrdering: true });
});

test("login rejects missing credentials", async () => {
    const res = createResponse();

    await loginUser({ body: { params: { email: "", password: "" } } } as unknown as Request, res);

    assert.equal(res.statusCodeValue, 403);
    assert.deepEqual(res.body, { message: "All fields are required" });
});

test("login rejects unknown users", async (t) => {
    const originalFindOne = (User as any).findOne;
    t.after(() => {
        (User as any).findOne = originalFindOne;
    });
    (User as any).findOne = async () => null;
    const res = createResponse();

    await loginUser({
        body: { params: { email: "missing@example.test", password: "password" } }
    } as unknown as Request, res);

    assert.equal(res.statusCodeValue, 403);
    assert.deepEqual(res.body, { message: "Auth has failed" });
});

test("login rejects incorrect passwords", async (t) => {
    const originalFindOne = (User as any).findOne;
    t.after(() => {
        (User as any).findOne = originalFindOne;
    });
    (User as any).findOne = async () => ({
        _id: new Types.ObjectId(),
        email: "user@example.test",
        hashedPassword: "stored-hash",
        role: "user"
    });
    t.mock.method(bcrypt, "compare", async () => false);
    const res = createResponse();

    await loginUser({
        body: { params: { email: "user@example.test", password: "wrong-password" } }
    } as unknown as Request, res);

    assert.equal(res.statusCodeValue, 403);
    assert.deepEqual(res.body, { error: "Authentication failed" });
});

test("login persists refresh token and issues access and refresh cookies", async (t) => {
    process.env.SECRET_KEY = "test-access-secret";
    process.env.REFRESH_TOKEN_SECRET = "test-refresh-secret";
    const userId = new Types.ObjectId();
    const originalFindOne = (User as any).findOne;
    const originalUpdateOne = (User as any).updateOne;
    t.after(() => {
        (User as any).findOne = originalFindOne;
        (User as any).updateOne = originalUpdateOne;
    });
    (User as any).findOne = async (query: Record<string, unknown>) => {
        assert.equal(query.email, "user@example.test");
        return {
            _id: userId,
            email: "user@example.test",
            hashedPassword: "stored-hash",
            firstName: "Ada", lastName: "Smith", refreshTokens: ["existing-token"], extraPrivateField: true,
            role: "user"
        };
    };
    let updateArguments: any[] = [];
    (User as any).updateOne = async (...args: any[]) => {
        updateArguments = args;
    };
    t.mock.method(bcrypt, "compare", async (password: string, hash: string) => {
        assert.equal(password, "correct-password");
        assert.equal(hash, "stored-hash");
        return true;
    });
    const res = createResponse();

    await loginUser({
        body: { params: { email: "user@example.test", password: "correct-password" } }
    } as unknown as Request, res);

    assert.equal(res.statusCodeValue, 200);
    assert.equal(typeof (res.body as { tokenExpiresAt: number }).tokenExpiresAt, "number");
    assert.deepEqual((res.body as { user: unknown }).user, {
        _id: userId, firstName: "Ada", lastName: "Smith", role: "user"
    });
    assert.equal(updateArguments[0]._id.toString(), userId.toString());
    assert.equal(typeof updateArguments[1].$push.refreshTokens, "string");

    const accessCookie = res.cookiesSet.find(cookie => cookie.name === "token");
    const refreshCookie = res.cookiesSet.find(cookie => cookie.name === "refreshToken");
    assert.ok(accessCookie);
    assert.ok(refreshCookie);
    assert.equal(accessCookie.options.maxAge, 3 * 60 * 60 * 1000);
    assert.equal(refreshCookie.options.maxAge, 7 * 24 * 60 * 60 * 1000);
    assert.equal(accessCookie.options.httpOnly, true);
    assert.equal(refreshCookie.options.httpOnly, true);

    const accessPayload = jwt.verify(accessCookie.value, process.env.SECRET_KEY) as jwt.JwtPayload;
    const refreshPayload = jwt.verify(refreshCookie.value, process.env.REFRESH_TOKEN_SECRET) as jwt.JwtPayload;
    assert.equal(accessPayload.userId, userId.toString());
    assert.equal(accessPayload.email, "user@example.test");
    assert.equal(accessPayload.role, "user");
    assert.equal(refreshPayload.userId, userId.toString());
});

test("login rejects missing server auth secrets", async () => {
    delete process.env.SECRET_KEY;
    delete process.env.REFRESH_TOKEN_SECRET;
    const res = createResponse();

    await loginUser({
        body: { params: { email: "user@example.test", password: "password" } }
    } as unknown as Request, res);

    assert.equal(res.statusCodeValue, 500);
});

test("refresh rejects missing refresh cookie", async () => {
    const res = createResponse();

    await refreshToken({ cookies: {} } as unknown as Request, res);

    assert.equal(res.statusCodeValue, 400);
    assert.deepEqual(res.body, { message: "Refresh token is required" });
});

test("refresh revokes invalid signed refresh tokens", async (t) => {
    process.env.SECRET_KEY = "test-access-secret";
    process.env.REFRESH_TOKEN_SECRET = "test-refresh-secret";
    const originalUpdateOne = (User as any).updateOne;
    t.after(() => {
        (User as any).updateOne = originalUpdateOne;
    });
    let updateArguments: any[] = [];
    (User as any).updateOne = async (...args: any[]) => {
        updateArguments = args;
    };
    const res = createResponse();

    await refreshToken({
        cookies: { refreshToken: "invalid.refresh.token" }
    } as unknown as Request, res);

    assert.equal(res.statusCodeValue, 401);
    assert.deepEqual(res.body, { message: "Invalid refresh token" });
    assert.deepEqual(updateArguments[0], { refreshTokens: "invalid.refresh.token" });
    assert.deepEqual(updateArguments[1], { $pull: { refreshTokens: "invalid.refresh.token" } });
    assert.deepEqual(res.cookiesCleared.map(cookie => cookie.name), ["token", "refreshToken"]);
});

test("refresh revokes refresh tokens not stored for a user", async (t) => {
    process.env.SECRET_KEY = "test-access-secret";
    process.env.REFRESH_TOKEN_SECRET = "test-refresh-secret";
    const originalFindOne = (User as any).findOne;
    const originalUpdateOne = (User as any).updateOne;
    t.after(() => {
        (User as any).findOne = originalFindOne;
        (User as any).updateOne = originalUpdateOne;
    });
    const userId = new Types.ObjectId().toString();
    const storedRefreshToken = jwt.sign({ userId }, process.env.REFRESH_TOKEN_SECRET, { expiresIn: "7d" });
    (User as any).findOne = async () => null;
    let updateArguments: any[] = [];
    (User as any).updateOne = async (...args: any[]) => {
        updateArguments = args;
    };
    const res = createResponse();

    await refreshToken({
        cookies: { refreshToken: storedRefreshToken }
    } as unknown as Request, res);

    assert.equal(res.statusCodeValue, 401);
    assert.deepEqual(res.body, { message: "Invalid refresh token" });
    assert.deepEqual(updateArguments[1], { $pull: { refreshTokens: storedRefreshToken } });
    assert.deepEqual(res.cookiesCleared.map(cookie => cookie.name), ["token", "refreshToken"]);
});

test("logout removes a refresh token and clears auth cookies", async (t) => {
    const originalUpdateOne = (User as any).updateOne;
    t.after(() => {
        (User as any).updateOne = originalUpdateOne;
    });
    let updateArguments: any[] = [];
    (User as any).updateOne = async (...args: any[]) => {
        updateArguments = args;
    };
    const res = createResponse();

    await logoutUser({
        cookies: { refreshToken: "refresh-token-to-remove" }
    } as unknown as Request, res);

    assert.equal(res.statusCodeValue, 200);
    assert.deepEqual(res.body, { message: "Logged out" });
    assert.deepEqual(updateArguments[0], { refreshTokens: "refresh-token-to-remove" });
    assert.deepEqual(updateArguments[1], { $pull: { refreshTokens: "refresh-token-to-remove" } });
    assert.deepEqual(res.cookiesCleared.map(cookie => cookie.name), ["token", "refreshToken"]);
});

test("user verification rejects missing and invalid tokens", () => {
    process.env.SECRET_KEY = "test-access-secret";
    const missingRes = createResponse();
    let nextCalled = false;

    userVerification({ cookies: {}, headers: {} } as unknown as Request, missingRes, () => {
        nextCalled = true;
    });
    assert.equal(nextCalled, false);
    assert.equal(missingRes.statusCodeValue, 401);
    assert.equal(missingRes.body, "Unauthorized");

    const invalidRes = createResponse();
    assert.throws(() => {
        userVerification({
            cookies: { token: "invalid.token" },
            headers: {}
        } as unknown as Request, invalidRes, () => undefined);
    });
});

test("quote HTML sanitizer removes executable markup and unsafe protocols", () => {
    const sanitized = sanitizeQuoteHtml(
        '<p onclick="alert(1)">Safe <strong>quote</strong></p>' +
        '<script>alert(1)</script><img src=x onerror="alert(1)">' +
        '<a href="javascript:alert(1)">bad link</a>' +
        '<a href="https://example.test" target="_blank">good link</a>'
    );

    assert.doesNotMatch(sanitized, /<script|onclick|onerror|javascript:/i);
    assert.match(sanitized, /<strong>quote<\/strong>/);
    assert.match(sanitized, /<a[^>]*href="https:\/\/example\.test"/);
    assert.match(sanitized, /rel="noopener noreferrer"/);
});

test("cross-site mutation middleware rejects untrusted origins and allows approved origins", () => {
    process.env.NODE_ENV = "production";
    const middleware = rejectCrossSiteMutations(["https://allowed.example"]);

    const rejectedRes = createResponse();
    let rejectedNext = false;
    middleware({
        method: "POST",
        get: (name: string) => name.toLowerCase() === "origin" ? "https://attacker.example" : undefined
    } as unknown as Request, rejectedRes, () => {
        rejectedNext = true;
    });
    assert.equal(rejectedNext, false);
    assert.equal(rejectedRes.statusCodeValue, 403);

    const allowedRes = createResponse();
    let allowedNext = false;
    middleware({
        method: "DELETE",
        get: (name: string) => name.toLowerCase() === "origin" ? "https://allowed.example" : undefined
    } as unknown as Request, allowedRes, () => {
        allowedNext = true;
    });
    assert.equal(allowedNext, true);
    assert.equal(allowedRes.statusCodeValue, undefined);

    delete process.env.NODE_ENV;
});

test("user directory responses exclude hashed passwords and refresh tokens", async (t) => {
    const originalFind = (User as any).find;
    const originalFindById = (User as any).findById;
    t.after(() => {
        (User as any).find = originalFind;
        (User as any).findById = originalFindById;
    });

    let allUserProjection = "";
    (User as any).find = () => ({
        select: async (projection: string) => {
            allUserProjection = projection;
            return [{ _id: "1", firstName: "Ada", lastName: "Lovelace", role: "user" }];
        }
    });
    const allRes = createResponse();
    await getAllUsers({} as Request, allRes);
    assert.equal(allUserProjection, "firstName lastName email role deletedAt");
    assert.deepEqual((allRes.body as { users: unknown[] }).users[0], {
        _id: "1",
        firstName: "Ada",
        lastName: "Lovelace",
        role: "user"
    });

    let userProjection = "";
    (User as any).findById = () => ({
        select: async (projection: string) => {
            userProjection = projection;
            return { _id: "1", firstName: "Ada", lastName: "Lovelace", role: "user" };
        }
    });
    const userRes = createResponse();
    await getUser({ params: { id: "1" } } as unknown as Request, userRes);
    assert.equal(userProjection, "firstName lastName email role deletedAt");
    assert.deepEqual((userRes.body as { user: unknown }).user, {
        _id: "1",
        firstName: "Ada",
        lastName: "Lovelace",
        role: "user"
    });
});

test("public book lists project only display fields inside both user joins", async (t) => {
    let stages: any[] = [];
    t.mock.method(Book, "findOne", () => ({
        sort() { return this; },
        select() { return this; },
        lean: async () => null
    }));
    t.mock.method(Book, "aggregate", (pipeline: any[]) => {
        stages = pipeline;
        return { collation: async () => [] };
    });
    const res = createResponse();
    await getAllBooks({ query: {} } as Request, res);
    assert.equal(res.statusCodeValue, 200);
    const joins = stages.filter(s => s.$lookup?.from === "users").map(s => s.$lookup);
    assert.deepEqual(joins, ["owner", "readBy"].map(field => ({
        from: "users", localField: field, foreignField: "_id", as: field,
        pipeline: [{ $project: { _id: 1, firstName: 1, lastName: 1 } }]
    })));
});

test("book details restrict both populated user references to public fields", async () => {
    const { populateOptionsBook } = await import("../utils/constants");
    const users = populateOptionsBook.filter(p => p.model === "User");
    assert.deepEqual(users.map(p => p.path), ["owner", "readBy"]);
    for (const user of users) assert.equal(user.select, "_id firstName lastName");
});

test("default user queries exclude both credential fields", async (t) => {
    let projection: any;
    t.mock.method(User.collection, "findOne", async (_filter: unknown, options: any) => {
        projection = options.projection;
        return null;
    });
    await User.findOne({});
    assert.equal(projection.hashedPassword, 0);
    assert.equal(projection.refreshTokens, 0);
    await User.findOne({}, "+hashedPassword");
    assert.equal(projection.hashedPassword, undefined);
    assert.equal(projection.refreshTokens, 0);
});

test("quote detail and related quotes expose only public owner fields", async (t) => {
    const { default: Quote } = await import("../models/quote");
    const { getQuote } = await import("../controllers/quotesC");
    const selections: string[] = [];
    const query = () => ({
        populate(options: any[]) {
            selections.push(options.find(p => p.path === "owner").select);
            return this;
        },
        exec: async () => []
    });
    t.mock.method(Quote, "findById", query);
    t.mock.method(Quote, "find", query);
    await getQuote({ params: { id: "1" } } as unknown as Request, createResponse());
    assert.deepEqual(selections, ["_id firstName lastName", "_id firstName lastName"]);
});
