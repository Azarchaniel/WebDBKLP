import sanitize from "sanitize-html";

export const sanitizeQuoteHtml = (html: string): string => sanitize(html || "", {
    allowedTags: [
        "p", "br", "b", "i", "strong", "em", "u", "s",
        "ul", "ol", "li", "blockquote", "a", "span", "div"
    ],
    allowedAttributes: {
        a: ["href", "title", "target", "rel"],
        span: ["style"],
        div: ["style"]
    },
    allowedStyles: {
        "*": {
            "text-align": [/^(left|right|center|justify)$/],
            "color": [/^(#[0-9a-fA-F]{3,8}|rgb\([0-9,\s]+\)|[a-zA-Z]+)$/],
            "background-color": [/^(#[0-9a-fA-F]{3,8}|rgb\([0-9,\s]+\)|[a-zA-Z]+)$/]
        }
    },
    allowedSchemes: ["http", "https", "mailto"],
    allowedSchemesAppliedToAttributes: ["href"],
    transformTags: {
        a: sanitize.simpleTransform("a", { rel: "noopener noreferrer" }, true)
    }
});
