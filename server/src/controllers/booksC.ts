import { Response, Request } from 'express';
import { IBook, IUser } from '../types';
import Book from '../models/book';
import User from '../models/user';
import {
    createLookupStage,
    formatMongoDbDecimal,
    getIdFromArray,
    sortByParam,
    stringifyName,
    webScrapper
} from "../utils/utils";
import mongoose, { PipelineStage, Types } from 'mongoose';
import { optionFetchAllExceptDeleted, populateOptionsBook, publicUserLookup } from "../utils/constants";
import { buildPaginationPipeline, buildSearchQuery, fetchDataWithPagination } from "../utils/queryUtils";
import Autor from "../models/autor";
import Lp from "../models/lp";

const normalizeBook = (data: any): IBook => {
    const city = data.location ?
        Array.isArray(data.location?.city) ? data?.location?.city?.[0]?.value : data?.location?.city
        : null;
    const countryPublished = data.published ?
        Array.isArray(data.published?.country) ? data?.published?.country?.[0]?.key : data?.published?.country
        : null;

    return {
        autor: getIdFromArray(data.autor),
        editor: getIdFromArray(data.editor),
        translator: getIdFromArray(data.translator),
        ilustrator: getIdFromArray(data.ilustrator),
        readBy: getIdFromArray(data.readBy),
        owner: getIdFromArray(data.owner),
        published: {
            publisher: data.published?.publisher ?? "",
            year: data.published?.year ?? undefined,
            country: countryPublished
        },
        location: {
            city: city,
            shelf: data.location?.shelf ?? "",
        },
        language: data.language?.map((lang: { key: string; value: string }) => (lang?.key ?? lang)),
        numberOfPages: data.numberOfPages ? parseInt(data.numberOfPages) : undefined,
        title: data.title,
        subtitle: data.subtitle,
        content: data.content,
        edition: {
            no: data.edition?.no,
            title: data.edition?.title
        },
        serie: {
            no: data.serie?.no,
            title: data.serie?.title
        },
        ISBN: data.ISBN,
        note: data.note,
        dimensions: {
            height: data.dimensions?.height ? formatMongoDbDecimal(data.dimensions?.height) : undefined,
            width: data.dimensions?.width ? formatMongoDbDecimal(data.dimensions?.width) : undefined,
            thickness: data.dimensions?.thickness ? formatMongoDbDecimal(data.dimensions?.thickness) : undefined,
            weight: data.dimensions?.weight ? formatMongoDbDecimal(data.dimensions?.weight) : undefined
        },
        exLibris: data.exLibris,
        picture: data.picture,
        hrefGoodReads: data.hrefGoodReads,
        hrefDatabazeKnih: data.hrefDatabazeKnih
    } as unknown as IBook
}

const getAllBooks = async (req: Request, res: Response): Promise<void> => {
    try {
        const { page = "1", pageSize = "10000", search = "", sorting, filterUsers, filters = [] } = req.query;

        const searchFields = [
            "autor", "editor", "ilustrator", "translator", "title", "subtitle", "content", "edition", "serie", "note", "published", "ISBN"
        ];

        const lookupStages = [
            createLookupStage("autors", "autor", "autor"),
            createLookupStage("autors", "editor", "editor"),
            createLookupStage("autors", "ilustrator", "ilustrator"),
            createLookupStage("autors", "translator", "translator"),
            publicUserLookup("owner"),
            publicUserLookup("readBy")
        ];

        let additionalQuery: Record<string, any> = {};
        if (filterUsers) {
            additionalQuery = { owner: { $in: (filterUsers as string[]).map(userId => new Types.ObjectId(userId)) } };
        }

        const parsedPage = parseInt(page as string, 10);
        const parsedPageSize = parseInt(pageSize as string, 10);

        const { data, count } = await fetchDataWithPagination(
            Book,
            {
                page: isNaN(parsedPage) || parsedPage < 1 ? 1 : parsedPage,
                pageSize: isNaN(parsedPageSize) || parsedPageSize < 1 ? 10000 : parsedPageSize,
                search: search as string,
                sorting: sorting as string,
                searchFields,
                filters: (filters as any)
            },
            lookupStages,
            additionalQuery
        );

        res.status(200).json({ books: data, count });
    } catch (error) {
        console.error("Error fetching books:", error);
        res.status(500).json({ error: "Chyba pri získavaní kníh! " });
    }
};

const checkBooksUpdated = async (req: Request, res: Response): Promise<void> => {
    try {
        const { dataFrom } = req.query;

        // Find the most recently updated book
        const latestUpdate: {
            updatedAt: Date | undefined
        } = await Book.findOne().sort({ updatedAt: -1 }).select('updatedAt').lean() as unknown as {
            updatedAt: Date | undefined
        };

        if (dataFrom && latestUpdate?.updatedAt && !isNaN(Number(dataFrom))) {
            const dataFromNumber = Number(dataFrom);
            const latestUpdateTime = latestUpdate?.updatedAt?.getTime();

            // Check if dataFrom is provided and if it's more recent than the latest update
            if (dataFromNumber >= latestUpdateTime) {
                // No new data, send 204 No Content and return
                res.status(204).end();
                return;
            }
        }

        // Data is not up-to-date, send 200 OK with the latest update timestamp
        res.status(200).json({ latestUpdate: latestUpdate?.updatedAt });
    } catch (error) {
        console.error("Error checking book updates:", error);
        res.status(500).json({ error: "Chyba pri získavaní informácií o dátume kníh! " });
    }
};

const getBooksByIds = async (req: Request, res: Response): Promise<void> => {
    try {
        let { ids, search = "", page = "1", pageSize = "10" } = req.query;
        const searchFields = [
            "autor", "editor", "ilustrator", "translator", "title", "subtitle", "content", "edition", "serie", "note", "published", "ISBN"
        ];

        // Validate and parse query parameters
        const parsedIds = Array.isArray(ids) ? ids : typeof ids === "string" ? [ids] : [];
        const parsedPage = parseInt(page as string, 10);
        const parsedPageSize = parseInt(pageSize as string, 10);

        // Ensure parsedPage and parsedPageSize are positive integers
        const validPage = !isNaN(parsedPage) && parsedPage > 0 ? parsedPage : 1;
        const validPageSize = !isNaN(parsedPageSize) && parsedPageSize > 0 ? parsedPageSize : 10;

        // Build the query
        const query: mongoose.QueryFilter<IBook> = {
            _id: { $in: parsedIds.map((id) => new Types.ObjectId(id as string)) }
        };

        Object.assign(query, buildSearchQuery(search as string, searchFields));

        // Aggregation pipeline
        const pipeline: PipelineStage[] = [
            { $match: query }, // Match by query (ids and search)
            createLookupStage("autors", "autor", "autor")
        ];
        const paginationPipeline = buildPaginationPipeline(validPage, validPageSize, { title: 1 }) as PipelineStage.FacetPipelineStage[]

        const [result] = await Book.aggregate([
            ...pipeline,
            {
                $facet: {
                    books: paginationPipeline,
                    count: [{ $count: "count" }]
                }
            }
        ]).collation({
            locale: "cs",
            strength: 2,
            numericOrdering: true
        });

        res.status(200).json({
            books: result?.books ?? [],
            count: result?.count?.[0]?.count ?? 0
        });
    } catch (error) {
        console.error("Error fetching books by ids:", error);
        res.status(500).json({ error: "Chyba pri získavaní kníh! " });
    }
};

const getPageByStartingLetter = async (req: Request, res: Response): Promise<void> => {
    try {
        let { pageSize = "10000", filterUsers, letter = "", model } = req.query;

        if (!letter || letter.length !== 1) {
            res.status(500).json({ error: "Nevalidné písmeno." });
            return;
        }

        // Dynamically select the model based on the 'model' query parameter
        let selectedModel: mongoose.Model<any>;
        let lookupColumn: string;
        switch (model) {
            case "books":
                selectedModel = Book;
                lookupColumn = "title";
                break;
            case "autors":
                selectedModel = Autor;
                lookupColumn = "lastName";
                break;
            case "lp":
                selectedModel = Lp;
                lookupColumn = "title";
                break;
            default:
                res.status(500).json({ error: "Neznámy typ objektu!" });
                return;
        }

        let query: Record<string, any> = { deletedAt: { $eq: null } };

        if (filterUsers) {
            query = { ...query, owner: { $in: (filterUsers as string[]).map(userId => new Types.ObjectId(userId)) } };
        }

        // Count items before the first matching item
        const countBefore = await selectedModel.aggregate([
            { $match: query },
            { $match: { [lookupColumn]: { $lt: letter } } }, // Count items with titles before the letter
            { $count: "count" }
        ]).collation({ locale: "cs", strength: 2, numericOrdering: true });

        const position = countBefore.length > 0 ? countBefore[0].count : 0;

        // Calculate the page number
        const page = Math.ceil((position + 1) / parseInt(pageSize as string));

        res.status(200).json({ page });
    } catch (error) {
        console.error("Error calculating page:", error);
        res.status(500).json({ error: "Chyba pri presune na stranu!" });
    }
};

const getBook = async (req: Request, res: Response): Promise<void> => {
    try {
        const book = await Book
            .findById(req.params.id)
            .populate(populateOptionsBook)
            .exec();
        res.status(200).json({ book: book })
    } catch (err) {
        res.status(500).json({ error: "Chyba pri získavaní knihy! " });
        console.error("Error fetching book:", err);
    }
}

const addBook = async (req: Request, res: Response): Promise<void> => {
    try {
        const data = req.body[0];

        const book: IBook = normalizeBook(data);

        const bookToSave = new Book(book);

        const newBook: IBook = (await bookToSave.save()).toObject();

        res.status(200).json({ message: 'Book added', book: newBook })
    } catch (error) {
        res.status(500).json({ error: "Chyba pri pridávaní knihy! " });
        console.error("Error adding book:", error);
    }
}

const updateBook = async (req: Request, res: Response): Promise<void> => {
    try {
        const {
            params: { id },
            body,
        } = req;

        const book = normalizeBook(body);

        const updateBook = await Book.findByIdAndUpdate(
            { _id: id },
            book,
            { new: true }
        ).populate(populateOptionsBook);

        res.status(200).json({
            message: 'Book updated',
            book: updateBook
        })
    } catch (error) {
        res.status(500).json({ error: "Chyba pri aktualizácii knihy! " });
        console.error("Error updating book:", error);
    }
}

const deleteBook = async (req: Request, res: Response): Promise<void> => {
    try {
        const {
            params: { id },
            body,
        } = req
        const deletedBook = await Book.findByIdAndUpdate(
            { _id: id },
            {
                ...body,
                deletedAt: new Date()
            }
        )
        res.status(200).json({
            message: 'Book deleted',
            book: deletedBook,
        })
    } catch (error) {
        res.status(500).json({ error: "Chyba pri mazaní knihy! " });
        console.error("Error deleting book:", error);
    }
}

const getInfoFromISBN = async (req: Request, res: Response): Promise<void> => {
    try {
        const {
            params: { isbn }
        } = req;

        const bookInfo = await webScrapper(isbn);

        if (bookInfo) {
            res.status(200).json(bookInfo);
        } else {
            res.status(404).json({ error: "Kniha nebola nájdená." });
        }
    } catch (err: any) {
        res.status(500).json({ error: "Chyba pri získavaní informácií o knihe! " });
        console.error("Problem at web scrapping:", err);
    }
}

const getUniqueFieldValues = async (_: Request, res: Response): Promise<void> => {
    try {
        const collator = new Intl.Collator(['sk', 'cs', 'en'], {
            sensitivity: 'base',
            numeric: true,
            ignorePunctuation: true
        });

        const getComparableText = (value: any): string => {
            if (value === null || value === undefined) return '';

            if (typeof value === 'string') return value.trim();
            if (typeof value === 'number' || typeof value === 'boolean') return String(value);

            if (typeof value === 'object') {
                if (typeof value.name === 'string') return value.name.trim();
                if (typeof value.title === 'string') return value.title.trim();
                if (typeof value.showValue === 'string') return value.showValue.trim();
                if (typeof value.value === 'string') return value.value.trim();
                if (typeof value.value === 'number' || typeof value.value === 'boolean') return String(value.value);
                if (typeof value.key === 'string') return value.key.trim();
            }

            return String(value);
        };

        const splitDisplayName = (name: string): { last: string; first: string; full: string } => {
            const normalized = (name || '').trim();
            const [lastName = '', ...rest] = normalized.split(',');
            const firstName = rest.join(',').trim();

            if (rest.length === 0) {
                return { last: normalized, first: '', full: normalized };
            }

            return { last: lastName.trim(), first: firstName, full: normalized };
        };

        const sortValuesForField = (fieldName: string, values: any[]): any[] => {
            if (!Array.isArray(values)) return [];

            const isReferenceField = ['autor', 'editor', 'translator', 'ilustrator', 'owner', 'readBy'].includes(fieldName);

            if (isReferenceField) {
                return [...values].sort((a, b) => {
                    const aName = splitDisplayName(getComparableText(a));
                    const bName = splitDisplayName(getComparableText(b));

                    const byLastName = collator.compare(aName.last, bName.last);
                    if (byLastName !== 0) return byLastName;

                    const byFirstName = collator.compare(aName.first, bName.first);
                    if (byFirstName !== 0) return byFirstName;

                    return collator.compare(aName.full, bName.full);
                });
            }

            return [...values].sort((a, b) => collator.compare(getComparableText(a), getComparableText(b)));
        };

        const facetStage: Record<string, any[]> = {};

        // --- Fields to explicitly exclude ---
        const excludedFields = [
            '_id',
            'normalizedSearchField',
            'picture',
            'hrefDatabazeKnih',
            'hrefGoodReads',
            '__v',
            'deletedAt',
            'createdAt',
            'updatedAt',
            'wasChecked',
            'dimensions',
            'numberOfPages',
            'published.year'
        ];

        // Reference fields mapping
        const referenceFields: Record<string, { modelName: string, collectionName: string }> = {
            'autor': { modelName: 'Autor', collectionName: Autor.collection.name },
            'editor': { modelName: 'Autor', collectionName: Autor.collection.name },
            'translator': { modelName: 'Autor', collectionName: Autor.collection.name },
            'ilustrator': { modelName: 'Autor', collectionName: Autor.collection.name },
            'owner': { modelName: 'User', collectionName: User.collection.name },
            'readBy': { modelName: 'User', collectionName: User.collection.name },
        };

        // Define nested schema fields based on the provided schema
        const nestedSchemaFields = [
            'edition',
            'serie',
            'dimensions',
            'published',
            'location'
        ];

        // Track all fields including nested ones to process separately
        const allFields: string[] = [];

        // First, collect all schema paths including nested ones
        for (const path in Book.schema.paths) {
            if (excludedFields.includes(path)) {
                continue;
            }

            // Check if this is a top-level field that has a nested schema
            if (nestedSchemaFields.includes(path)) {
                // For nested schema fields, get their sub-paths
                const subSchema = Book.schema.paths[path].schema;
                if (subSchema) {
                    // For each sub-path, create a dotted path notation
                    for (const subPath in subSchema.paths) {
                        if (subPath !== '_id' && !subPath.startsWith('$')) {
                            const fullPath = `${path}.${subPath}`;
                            allFields.push(fullPath);
                        }
                    }
                }
            } else {
                // Regular field
                allFields.push(path);
            }
        }

        // Now process each field (including nested ones) to build facet pipelines
        for (const fieldName of allFields) {
            // Skip excluded fields
            if (excludedFields.includes(fieldName)) {
                continue;
            }

            // Determine if this is a nested field
            const isNestedField = fieldName.includes('.');

            // For nested fields, we need to check the parent field's schema
            let isArrayField = false;
            if (isNestedField) {
                const [parentField] = fieldName.split('.');
                const parentSchema = Book.schema.paths[parentField];
                isArrayField = parentSchema && parentSchema.instance === 'Array';
            } else {
                // For regular fields, check directly
                const fieldSchema = Book.schema.paths[fieldName];
                isArrayField = fieldSchema && fieldSchema.instance === 'Array';
            }

            // Check if this is a reference field
            const refInfo = referenceFields[fieldName];
            const isReference = !!refInfo;

            // Use a safe key for the facet stage (replace dots with underscores for MongoDB)
            const facetKey = fieldName?.replace(/\./g, '_');

            // Build the pipeline
            let fieldPipeline: any[] = [];
            let groupTargetField: string;
            let sortTargetField = '_id';

            // For nested fields, we need to handle them differently
            if (isNestedField) {
                // Extract the value using $project first
                groupTargetField = `$${fieldName}`;

                // Match stage for nested fields
                const matchStage = {
                    $match: {
                        $expr: {
                            $ne: [{ $ifNull: [`$${fieldName}`, null] }, null]
                        }
                    }
                };
                fieldPipeline.push(matchStage);
            } else {
                groupTargetField = `$${fieldName}`;

                // Match stage for regular fields
                const matchConditions: any = { [fieldName]: { $exists: true, $ne: null } };
                const matchStage = { $match: matchConditions };

                // Handle array fields
                if (isArrayField) {
                    fieldPipeline.push({ $unwind: `$${fieldName}` });
                    fieldPipeline.push(matchStage);
                } else {
                    fieldPipeline.push(matchStage);
                }
            }

            // Handle reference fields with lookup
            if (isReference && refInfo) {
                const lookupAsField = `${facetKey}_populated`;
                groupTargetField = `$${lookupAsField}`;
                sortTargetField = refInfo.modelName === 'Autor' ? '_id.lastName' : '_id.firstName';

                fieldPipeline.push(refInfo.modelName === "User" ? publicUserLookup(fieldName, lookupAsField) : {
                    $lookup: {
                        from: refInfo.collectionName,
                        localField: fieldName,
                        foreignField: '_id',
                        as: lookupAsField
                    }
                });
                fieldPipeline.push({
                    $unwind: { path: `$${lookupAsField}`, preserveNullAndEmptyArrays: true }
                });
                fieldPipeline.push({ $match: { [lookupAsField]: { $ne: null } } });
            }

            // Grouping stage
            fieldPipeline.push({ $group: { _id: groupTargetField } });

            // Sorting stage
            fieldPipeline.push({ $sort: { [sortTargetField]: 1 } });

            // Projection stage
            fieldPipeline.push({ $project: { _id: 0, value: "$_id" } });

            // Add the pipeline to the facet stage
            facetStage[facetKey] = fieldPipeline;
        }

        // Execute the aggregation
        const results = await Book.aggregate([
            { $match: { deletedAt: { $eq: null } } },
            { $facet: facetStage }
        ]);

        // Process and format the results
        const uniqueValues: Record<string, any[]> = {};
        if (results.length > 0) {
            const facetResult = results[0];

            for (const key in facetResult) {
                // Convert the facet key back to the original field name (with dots)
                const originalFieldName = key?.replace(/_/g, '.');
                const isRef = !!referenceFields[originalFieldName];

                uniqueValues[originalFieldName] = facetResult[key]
                    .map((item: { value: any }) => {
                        let value = item.value;

                        // Handle reference fields
                        if (isRef && typeof value === 'object' && value !== null) {
                            return {
                                _id: value._id?.toString(),
                                name: value.name || (value.firstName || value.lastName ? stringifyName(value) : false) || value.title || value._id?.toString()
                            };
                        }

                        // Convert MongoDB specific types
                        if (value instanceof Types.ObjectId) {
                            return value.toString();
                        }
                        if (value instanceof mongoose.Types.Decimal128) {
                            return value.toString();
                        }

                        return value;
                    })
                    .filter((value: any) => value !== null && value !== undefined);

                uniqueValues[originalFieldName] = sortValuesForField(
                    originalFieldName,
                    uniqueValues[originalFieldName]
                );
            }
        }
        res.status(200).json(uniqueValues);

    } catch (error) {
        console.error("Error fetching unique field values:", error);
        res.status(500).json({ error: "Chyba pri získavaní unikátnych hodnôt! " });
    }
};

const dashboard = {
    getDimensionsStatistics: async (_: Request, res: Response): Promise<void> => {
        try {
            const result = await Book.aggregate([
                {
                    $match: {
                        deletedAt: undefined // Exclude documents that are deleted
                    }
                },
                {
                    $facet: {
                        stats: [
                            {
                                $group: {
                                    _id: null,
                                    sumHeight: { $sum: "$dimensions.height" },
                                    avgHeight: { $avg: "$dimensions.height" },
                                    minHeight: { $min: "$dimensions.height" },
                                    maxHeight: { $max: "$dimensions.height" },
                                    heights: { $push: "$dimensions.height" },
                                    sumWidth: { $sum: "$dimensions.width" },
                                    avgWidth: { $avg: "$dimensions.width" },
                                    minWidth: { $min: "$dimensions.width" },
                                    maxWidth: { $max: "$dimensions.width" },
                                    widths: { $push: "$dimensions.width" },
                                    sumThickness: { $sum: "$dimensions.thickness" },
                                    avgThickness: { $avg: "$dimensions.thickness" },
                                    minThickness: { $min: "$dimensions.thickness" },
                                    maxThickness: { $max: "$dimensions.thickness" },
                                    thickness: { $push: "$dimensions.thickness" },
                                    sumWeight: { $sum: "$dimensions.weight" },
                                    avgWeight: { $avg: "$dimensions.weight" },
                                    minWeight: { $min: "$dimensions.weight" },
                                    maxWeight: { $max: "$dimensions.weight" },
                                    weights: { $push: "$dimensions.weight" }
                                }
                            },
                            {
                                $project: {
                                    sumHeight: 1,
                                    avgHeight: 1,
                                    minHeight: 1,
                                    maxHeight: 1,
                                    medianHeight: {
                                        $let: {
                                            vars: {
                                                sortedArray: "$heights",
                                                len: { $size: "$heights" }
                                            },
                                            in: {
                                                $cond: [
                                                    { $eq: [{ $mod: ["$$len", 2] }, 0] },
                                                    {
                                                        $avg: [
                                                            { $arrayElemAt: ["$$sortedArray", { $divide: ["$$len", 2] }] },
                                                            { $arrayElemAt: ["$$sortedArray", { $subtract: [{ $divide: ["$$len", 2] }, 1] }] }
                                                        ]
                                                    },
                                                    { $arrayElemAt: ["$$sortedArray", { $floor: { $divide: ["$$len", 2] } }] }
                                                ]
                                            }
                                        }
                                    },
                                    sumWidth: 1,
                                    avgWidth: 1,
                                    minWidth: 1,
                                    maxWidth: 1,
                                    medianWidth: {
                                        $let: {
                                            vars: {
                                                sortedArray: "$widths",
                                                len: { $size: "$widths" }
                                            },
                                            in: {
                                                $cond: [
                                                    { $eq: [{ $mod: ["$$len", 2] }, 0] },
                                                    {
                                                        $avg: [
                                                            { $arrayElemAt: ["$$sortedArray", { $divide: ["$$len", 2] }] },
                                                            { $arrayElemAt: ["$$sortedArray", { $subtract: [{ $divide: ["$$len", 2] }, 1] }] }
                                                        ]
                                                    },
                                                    { $arrayElemAt: ["$$sortedArray", { $floor: { $divide: ["$$len", 2] } }] }
                                                ]
                                            }
                                        }
                                    },
                                    sumThickness: 1,
                                    avgThickness: 1,
                                    minThickness: 1,
                                    maxThickness: 1,
                                    medianThickness: {
                                        $let: {
                                            vars: {
                                                sortedArray: "$thickness",
                                                len: { $size: "$thickness" }
                                            },
                                            in: {
                                                $cond: [
                                                    { $eq: [{ $mod: ["$$len", 2] }, 0] },
                                                    {
                                                        $avg: [
                                                            { $arrayElemAt: ["$$sortedArray", { $divide: ["$$len", 2] }] },
                                                            { $arrayElemAt: ["$$sortedArray", { $subtract: [{ $divide: ["$$len", 2] }, 1] }] }
                                                        ]
                                                    },
                                                    { $arrayElemAt: ["$$sortedArray", { $floor: { $divide: ["$$len", 2] } }] }
                                                ]
                                            }
                                        }
                                    },
                                    sumWeight: 1,
                                    avgWeight: 1,
                                    minWeight: 1,
                                    maxWeight: 1,
                                    medianWeight: {
                                        $let: {
                                            vars: {
                                                sortedArray: "$weights",
                                                len: { $size: "$weights" }
                                            },
                                            in: {
                                                $cond: [
                                                    { $eq: [{ $mod: ["$$len", 2] }, 0] },
                                                    {
                                                        $avg: [
                                                            { $arrayElemAt: ["$$sortedArray", { $divide: ["$$len", 2] }] },
                                                            { $arrayElemAt: ["$$sortedArray", { $subtract: [{ $divide: ["$$len", 2] }, 1] }] }
                                                        ]
                                                    },
                                                    { $arrayElemAt: ["$$sortedArray", { $floor: { $divide: ["$$len", 2] } }] }
                                                ]
                                            }
                                        }
                                    }
                                }
                            }
                        ],
                        modeHeight: [
                            { $match: { "dimensions.height": { $ne: null } } },
                            { $group: { _id: "$dimensions.height", modeHeight: { $sum: 1 } } },
                            { $sort: { modeHeight: -1 } },
                            { $limit: 1 },
                            {
                                $project: {
                                    _id: 0,
                                    modeHeight: "$_id"
                                }
                            }
                        ],
                        modeWidth: [
                            { $match: { "dimensions.width": { $ne: null } } },
                            { $group: { _id: "$dimensions.width", modeWidth: { $sum: 1 } } },
                            { $sort: { modeWidth: -1 } },
                            { $limit: 1 },
                            {
                                $project: {
                                    _id: 0,
                                    modeWidth: "$_id"
                                }
                            }
                        ],
                        modeThickness: [
                            { $match: { "dimensions.thickness": { $ne: null } } },
                            { $group: { _id: "$dimensions.thickness", modeThickness: { $sum: 1 } } },
                            { $sort: { modeThickness: -1 } },
                            { $limit: 1 },
                            {
                                $project: {
                                    _id: 0,
                                    modeThickness: "$_id"
                                }
                            }
                        ],
                        modeWeight: [
                            { $match: { "dimensions.weight": { $ne: null } } },
                            { $group: { _id: "$dimensions.weight", modeWeight: { $sum: 1 } } },
                            { $sort: { modeWeight: -1 } },
                            { $limit: 1 },
                            {
                                $project: {
                                    _id: 0,
                                    modeWeight: "$_id"
                                }
                            }
                        ]
                    }
                },
                {
                    $project: {
                        sumHeight: "$stats.sumHeight",
                        avgHeight: "$stats.avgHeight",
                        minHeight: "$stats.minHeight",
                        maxHeight: "$stats.maxHeight",
                        medianHeight: "$stats.medianHeight",
                        modeHeight: "$modeHeight.modeHeight",
                        sumWidth: "$stats.sumWidth",
                        avgWidth: "$stats.avgWidth",
                        minWidth: "$stats.minWidth",
                        maxWidth: "$stats.maxWidth",
                        medianWidth: "$stats.medianWidth",
                        modeWidth: "$modeWidth.modeWidth",
                        sumThickness: "$stats.sumThickness",
                        avgThickness: "$stats.avgThickness",
                        minThickness: "$stats.minThickness",
                        maxThickness: "$stats.maxThickness",
                        medianThickness: "$stats.medianThickness",
                        modeThickness: "$modeThickness.modeThickness",
                        sumWeight: "$stats.sumWeight",
                        avgWeight: "$stats.avgWeight",
                        minWeight: "$stats.minWeight",
                        maxWeight: "$stats.maxWeight",
                        medianWeight: "$stats.medianWeight",
                        modeWeight: "$modeWeight.modeWeight"
                    }
                }
            ]);

            const formattedResult = {
                height: {
                    sum: result[0].sumHeight[0],
                    avg: result[0].avgHeight[0],
                    min: result[0].minHeight[0],
                    max: result[0].maxHeight[0],
                    mode: result[0].modeHeight[0],
                    median: result[0].medianHeight[0]
                },
                width: {
                    sum: result[0].sumWidth[0],
                    avg: result[0].avgWidth[0],
                    min: result[0].minWidth[0],
                    max: result[0].maxWidth[0],
                    mode: result[0].modeWidth[0],
                    median: result[0].medianWidth[0]
                },
                thickness: {
                    sum: result[0].sumThickness[0],
                    avg: result[0].avgThickness[0],
                    min: result[0].minThickness[0],
                    max: result[0].maxThickness[0],
                    mode: result[0].modeThickness[0],
                    median: result[0].medianThickness[0]
                },
                weight: {
                    sum: result[0].sumWeight[0],
                    avg: result[0].avgWeight[0],
                    min: result[0].minWeight[0],
                    max: result[0].maxWeight[0],
                    mode: result[0].modeWeight[0],
                    median: result[0].medianWeight[0]
                }
            };

            /*result of this monstrosity looks like this:
            {"height":{"sum":10,"avg":10,"min":10,"max":10,"mode":16,"median":10},
            "width":{"sum":10,"avg":10,"min":10,"max":10,"mode":1,"median":10},
            "thickness":{"sum":10,"avg":10,"min":10,"max":10,"mode":16,"median":10},
            "weight":{"sum":10,"avg":10,"min":10,"max":10,"mode":16,"median":10}}*/

            res.status(200).json(formattedResult);
        } catch (error: unknown) {
            console.error("Error while calculating statistics", error);
            res.status(500).json({ error: "Chyba pri získavaní rozmerových štatistík! " });
        }
    },
    getSizesGroups: async (_: Request, res: Response): Promise<void> => {
        try {
            const boundaries = [0, 5, 10, 15, 20, 25, 30, 35, 40, 100];

            // Single aggregation pipeline with $facet
            const aggregationPipeline = [
                {
                    $match: {
                        deletedAt: undefined // Exclude documents that are deleted
                    }
                },
                {
                    $facet: {
                        heightGroups: [
                            {
                                $bucket: {
                                    groupBy: "$dimensions.height",
                                    boundaries: boundaries,
                                    default: null,
                                    output: {
                                        count: { $sum: 1 }
                                    }
                                }
                            }
                        ],
                        widthGroups: [
                            {
                                $bucket: {
                                    groupBy: "$dimensions.width",
                                    boundaries: boundaries,
                                    default: null,
                                    output: {
                                        count: { $sum: 1 }
                                    }
                                }
                            }
                        ]
                    }
                }
            ];

            const results = await Book.aggregate(aggregationPipeline);

            // Extract height and width results
            const { heightGroups, widthGroups } = results[0];

            interface IDimensionGroup {
                _id: string | number; //10, 20 ... 40+
                count: number
            }

            // Total counts for normalization
            const totalHeightBooks = heightGroups.reduce((acc: number, current: IDimensionGroup) => acc + current.count, 0);
            const totalWidthBooks = widthGroups.reduce((acc: number, current: IDimensionGroup) => acc + current.count, 0);

            // Helper function to format the results
            const formatGroups = (groups: { _id: any; count: number }[], total: number) =>
                groups.map((group) => {
                    if (group._id) {
                        const lowerIndex = boundaries.indexOf(group._id);
                        const upperIndex = lowerIndex + 1;
                        return {
                            group: group._id >= 40 ? "40<" : `${boundaries[lowerIndex]}-${boundaries[upperIndex]}`,
                            count: group.count,
                            ratio: group.count / total,
                        };
                    } else {
                        return {
                            group: `Bez rozmerov`,
                            count: group.count,
                            ratio: group.count / total,
                        };
                    }
                });

            // Format both height and width groups
            const formattedHeight = formatGroups(heightGroups, totalHeightBooks);
            const formattedWidth = formatGroups(widthGroups, totalWidthBooks);

            res.status(200).json({
                height: formattedHeight,
                width: formattedWidth,
            });
        } catch (err) {
            console.error("Error while getSizesGroups", err);
            res.status(500).json({ error: "Chyba pri získavaní rozmerových skupín! " });
        }
    },
    getLanguageStatistics: async (_: Request, res: Response): Promise<void> => {
        try {
            const aggregationPipeline = [
                {
                    $match: {
                        deletedAt: undefined // Exclude documents that are deleted
                    }
                },
                {
                    $addFields: {
                        firstLanguage: { $arrayElemAt: ["$language", 0] }
                    }
                },
                {
                    $group: {
                        _id: "$firstLanguage",
                        count: { $sum: 1 }
                    }
                },
                {
                    $project: {
                        _id: 0,
                        language: "$_id",
                        count: 1
                    }
                }
            ];

            let data = await Book.aggregate(aggregationPipeline);
            // replace null in object with "-"
            data.forEach(function (object) {
                for (let key in object) {
                    if (object[key] == null || object[key] === "")
                        object[key] = "Bez jazyka";
                }
            });

            // merge count if key is same
            data = Object.values(
                data.reduce((acc: any, obj) => {
                    if (!acc[obj.language]) {
                        acc[obj.language] = { ...obj }; // Initialize with the first object
                    } else {
                        acc[obj.language].count += obj.count; // Merge count values
                    }
                    return acc;
                }, {})
            );

            res.status(200).json(data);
        } catch (error) {
            console.error("Error while calculating language statistics:", error);
            res.status(500).json({ error: "Chyba pri získavaní jazykových štatistík! " });
        }
    },
    countBooks: async (req: Request, res: Response): Promise<void> => {
        try {
            const {
                params: { userId }
            } = req

            let users = await User.find(optionFetchAllExceptDeleted);
            let response = [];

            if (userId) {
                const currUser = users.find(u => u._id.toString() === userId);

                response.push({
                    owner: { id: userId, firstName: currUser?.firstName ?? "", lastName: currUser?.lastName },
                    count: await Book.countDocuments({ owner: userId, deletedAt: undefined })
                });
            } else {
                let tempRes: any[] = [];
                for (let user of users) {
                    //get stats for every of users
                    tempRes.push(
                        {
                            owner: { id: user._id, firstName: user?.firstName ?? "", lastName: user?.lastName },
                            count: await Book.countDocuments({ owner: String(user._id), deletedAt: undefined })
                        }
                    )
                }

                // get stats for books without owner
                const query: mongoose.QueryFilter<IBook> = {
                    $or: [
                        { owner: { $exists: false } },
                        { owner: { $size: 0 } as any }
                    ],
                    deletedAt: undefined
                }

                tempRes.push(
                    {
                        owner: { id: '', firstName: '', lastName: '' },
                        count: await Book.countDocuments(query)
                    }
                )

                response = tempRes;
            }

            response = response.map(dt => ({ owner: dt.owner.firstName, count: dt.count }));
            const sortedData = sortByParam(response, "owner")
            sortedData.push({ owner: null, count: await Book.countDocuments({ deletedAt: undefined }) });

            res.status(200).json(sortedData);
        } catch (error) {
            console.error("Error counting books:", error);
            res.status(500).json({ error: "Chyba pri počítaní kníh! " });
        }
    },
    getReadBy: async (_: Request, res: Response): Promise<void> => {
        try {
            const users = (await User.find(optionFetchAllExceptDeleted).select('_id firstName lastName')) as Partial<IUser>[];
            const totalBooksRead = await Book.countDocuments({ deletedAt: { $ne: undefined } });

            const result: any[] = await Promise.all(
                users.map(async user => {
                    const userId = String(user._id);

                    const userStats: { name: string; stats: { user: string; count: number; ratio: number }[] } = {
                        name: user.firstName!,
                        stats: [],
                    };

                    for (const otherUser of users) {
                        const otherUserId = String(otherUser._id);

                        // Count books read by `user` that are owned by `otherUser`
                        const count = await Book.countDocuments({
                            owner: otherUserId,
                            readBy: { $in: [userId] },
                            deletedAt: undefined,
                        }) as number;

                        const ratio = totalBooksRead > 0 ? count / totalBooksRead : 0;

                        userStats.stats.push({
                            user: otherUser.firstName!,
                            count,
                            ratio: parseFloat(ratio.toFixed(2)),
                        });
                    }

                    return userStats;
                })
            );

            // Sort the result by array and then sort stats in every name
            const sortedData = sortByParam(result, 'name').map((item: any) => ({
                ...item,
                stats: sortByParam(item.stats, 'user'),
            }));

            res.status(200).json(sortedData);
        } catch (error) {
            console.error('Error calculating reading statistics:', error);
            res.status(500).json({ error: "Chyba pri získavaní štatistík čítania! " });
        }
    },
    getOldestBooks: async (_: Request, res: Response): Promise<void> => {
        try {
            const books = await Book
                .find({ deletedAt: undefined, "published.year": { $ne: null } })
                .sort({ "published.year": 1, title: 1 })
                .select("title published.year picture autor")
                .populate({ path: "autor", select: "firstName lastName" })
                .lean();

            const groupedByYear = new Map<number, { year: number; books: any[]; count: number }>();

            for (const book of books as any[]) {
                const year = Number(book?.published?.year);
                if (!Number.isFinite(year)) continue;

                if (!groupedByYear.has(year)) {
                    if (groupedByYear.size >= 10) continue;
                    groupedByYear.set(year, { year, books: [], count: 0 });
                }

                const group = groupedByYear.get(year)!;
                group.count += 1;

                if (group.books.length < 10) {
                    const authorDoc = Array.isArray(book.autor) ? book.autor[0] : book.autor;
                    group.books.push({
                        _id: book._id,
                        title: book.title,
                        year,
                        picture: book.picture ?? null,
                        author: authorDoc ? stringifyName(authorDoc) : ""
                    });
                }
            }

            res.status(200).json(Array.from(groupedByYear.values()));
        } catch (error) {
            console.error("Error fetching oldest books:", error);
            res.status(500).json({ error: "Chyba pri získavaní najstarších kníh! " });
        }
    },
    getRecentlyUpdatedBooks: async (_: Request, res: Response): Promise<void> => {
        try {
            const books = await Book
                .find({})
                .sort({ updatedAt: -1 })
                .limit(30)
                .select("title createdAt updatedAt deletedAt picture autor")
                .populate({ path: "autor", select: "firstName lastName" })
                .lean();

            const formattedBooks = (books as any[]).map((book) => {
                const authorDoc = Array.isArray(book.autor) ? book.autor[0] : book.autor;
                return {
                    _id: book._id,
                    title: book.title,
                    createdAt: book.createdAt,
                    updatedAt: book.updatedAt,
                    deletedAt: book.deletedAt ?? null,
                    picture: book.picture ?? null,
                    author: authorDoc ? stringifyName(authorDoc) : ""
                };
            });

            res.status(200).json(formattedBooks);
        } catch (error) {
            console.error("Error fetching recently updated books:", error);
            res.status(500).json({ error: "Chyba pri získavaní naposledy upravených kníh!" });
        }
    },
    getBiggestBooks: async (req: Request, res: Response): Promise<void> => {
        try {
            const { dimension = "height" } = req.query as { dimension?: string };
            const allowedDimensions = ["height", "width", "thickness", "weight", "square"];
            const safeDimension = allowedDimensions.includes(dimension) ? dimension : "height";

            if (safeDimension === "square") {
                const squareBooks = await Book.aggregate([
                    {
                        $match: {
                            deletedAt: undefined,
                            "dimensions.height": { $ne: null },
                            "dimensions.width": { $ne: null }
                        }
                    },
                    {
                        $addFields: {
                            heightDouble: { $toDouble: "$dimensions.height" },
                            widthDouble: { $toDouble: "$dimensions.width" }
                        }
                    },
                    {
                        $addFields: {
                            squareDelta: { $abs: { $subtract: ["$heightDouble", "$widthDouble"] } }
                        }
                    },
                    {
                        $match: {
                            squareDelta: 0
                        }
                    },
                    {
                        $sort: { squareDelta: 1, title: 1 }
                    },
                    {
                        $lookup: {
                            from: "autors",
                            localField: "autor",
                            foreignField: "_id",
                            as: "autor"
                        }
                    },
                    {
                        $project: {
                            _id: 1,
                            title: 1,
                            picture: 1,
                            height: "$heightDouble",
                            width: "$widthDouble",
                            value: "$squareDelta",
                            autor: { $slice: ["$autor", 1] }
                        }
                    }
                ]);

                const formattedSquareBooks = (squareBooks as any[]).map((book) => {
                    const authorDoc = Array.isArray(book.autor) ? book.autor[0] : book.autor;
                    const numericValue = Number(book.value);
                    return {
                        _id: book._id,
                        title: book.title,
                        value: Number.isFinite(numericValue) ? numericValue : null,
                        height: Number.isFinite(Number(book.height)) ? Number(book.height) : null,
                        width: Number.isFinite(Number(book.width)) ? Number(book.width) : null,
                        picture: book.picture ?? null,
                        author: authorDoc ? stringifyName(authorDoc) : ""
                    };
                });

                res.status(200).json(formattedSquareBooks);
                return;
            }

            const dimensionField = `dimensions.${safeDimension}`;
            const books = await Book
                .find({ deletedAt: undefined, [dimensionField]: { $ne: null } })
                .sort({ [dimensionField]: -1 })
                .limit(10)
                .select(`title ${dimensionField} picture autor`)
                .populate({ path: "autor", select: "firstName lastName" })
                .lean();

            const formattedBooks = (books as any[]).map((book) => {
                const dimValue = book.dimensions?.[safeDimension as keyof typeof book.dimensions];
                let numValue: number | null = null;
                if (dimValue !== null && dimValue !== undefined) {
                    const numericValue = Number(dimValue);
                    numValue = Number.isFinite(numericValue) ? numericValue : null;
                }

                const authorDoc = Array.isArray(book.autor) ? book.autor[0] : book.autor;
                return {
                    _id: book._id,
                    title: book.title,
                    value: numValue,
                    picture: book.picture ?? null,
                    author: authorDoc ? stringifyName(authorDoc) : ""
                };
            });

            res.status(200).json(formattedBooks);
        } catch (error) {
            console.error("Error fetching biggest books:", error);
            res.status(500).json({ error: "Chyba pri získavaní najväčších kníh! " });
        }
    }
}

export {
    getAllBooks,
    addBook,
    updateBook,
    deleteBook,
    getBook,
    dashboard,
    getInfoFromISBN,
    getBooksByIds,
    checkBooksUpdated,
    getPageByStartingLetter,
    getUniqueFieldValues,
    normalizeBook
}