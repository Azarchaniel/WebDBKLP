import {IPopulateOptions} from "../types";

export const optionFetchAllExceptDeleted = {deletedAt: undefined};

export enum AutorRole {
    AUTOR = "autor",
    ILUSTRATOR = "ilustrator",
    EDITOR = "editor",
    TRANSLATOR = "translator",
    BOARD_GAME_AUTOR = "boardGameAutor",
    MUSICIAN = "musician"
}

// Aggregations bypass Mongoose schema selection. Project inside each join.
const publicUserFields = { _id: 1, firstName: 1, lastName: 1 };
export const publicUserSelect = Object.keys(publicUserFields).join(" ");
export const publicUserLookup = (localField: string, as = localField) => ({
    $lookup: {
        from: "users", localField, foreignField: "_id", as,
        pipeline: [{ $project: publicUserFields }]
    }
});

export const populateOptionsBook: IPopulateOptions[] = [
    {path: 'autor', model: 'Autor'},
    {path: 'editor', model: 'Autor'},
    {path: 'ilustrator', model: 'Autor'},
    {path: 'translator', model: 'Autor'},
    {path: 'owner', model: 'User', select: publicUserSelect},
    {path: 'readBy', model: 'User', select: publicUserSelect}
];
