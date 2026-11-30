globalThis.INPUT_DETECTION_RULES = [
    {
        category: "Full Name",
        types: [],
        keywords: [
            "full-name", "fullname", "first-name", "firstname",
            "last-name", "lastname", "middle-name", "middlename",
            "given-name", "family-name", "your-name",
            "cc-name", "name-on-card", "card-holder"
        ]
    },
    {
        category: "Email Address",
        types: ["email"],
        keywords: [
            "email", "e-mail", "mail-address", "emailaddress"
        ]
    },
    {
        category: "Phone Number",
        types: ["tel"],
        keywords: [
            "phone", "mobile", "telephone", "telno",
            "cell", "cellno", "contact-number",
            "phone-number", "mobile-number"
        ]
    },

    {
        category: "Password",
        types: ["password"],
        keywords: [
            "password", "passwd", "pwd", "passcode",
            "login-password", "confirm-password"
        ]
    },
    {
        category: "Username",
        types: [],
        keywords: [
            "username", "user-name", "user-id",
            "login-id", "account-name"
        ]
    },
    {
        category: "Security Answer",
        types: [],
        keywords: [
            "security-answer", "secret-answer",
            "recovery-answer", "mother-maiden"
        ]
    },

    {
        category: "Aadhaar ID",
        types: [],
        keywords: [
            "aadhaar", "aadhar", "aadhaar-number",
            "aadhar-number", "uidai"
        ]
    },
    {
        category: "PAN ID",
        types: [],
        keywords: [
            "pan-number", "pan-card", "permanent-account-number"
        ]
    },
    {
        category: "Passport Number",
        types: [],
        keywords: [
            "passport", "passport-number", "passport-no"
        ]
    },
    {
        category: "Voter ID",
        types: [],
        keywords: [
            "voter-id", "voterid", "epic-number",
            "election-card"
        ]
    },
    {
        category: "Driving Licence",
        types: [],
        keywords: [
            "driving-licence", "driving-license",
            "dl-number", "licence-number", "license-number"
        ]
    },
    {
        category: "Other Government ID",
        types: [],
        keywords: [
            "government-id", "national-id",
            "identity-number", "identity-card"
        ]
    },

    {
        category: "Date of Birth",
        types: [],
        keywords: [
            "dob", "date-of-birth", "birth-date",
            "birthdate", "birthday"
        ]
    },
    {
        category: "Gender",
        types: [],
        keywords: [
            "gender", "sex"
        ]
    },
    {
        category: "Nationality",
        types: [],
        keywords: [
            "nationality", "citizenship"
        ]
    },
    {
        category: "Marital Status",
        types: [],
        keywords: [
            "marital-status", "marriage-status"
        ]
    },

    {
        category: "Home Address",
        types: [],
        keywords: [
            "address", "home-address", "residential-address",
            "street-address", "address-line", "postal-address"
        ],
        // "email-address", "ip-address", "web-address" are not home addresses
        exclude: ["email", "mail", "ip", "web", "url", "site", "wallet"]
    },
    {
        category: "PIN / ZIP Code",
        types: [],
        keywords: [
            "pincode", "pin-code", "postal-code",
            "zipcode", "zip-code"
        ]
    },
    {
        category: "Location",
        types: [],
        keywords: [
            "current-location", "geolocation",
            "latitude", "longitude"
        ]
    },

    {
        category: "Credit / Debit Card",
        types: [],
        keywords: [
            "cc-number", "card-number", "credit-card",
            "debit-card", "cardnumber", "payment-card"
        ]
    },
    {
        category: "Card CVV / CVC",
        types: [],
        keywords: [
            "cc-csc", "cvv", "cvc", "security-code",
            "card-verification"
        ]
    },
    {
        category: "Card Expiry Date",
        types: [],
        keywords: [
            "cc-exp", "expiry-date", "expiration-date",
            "card-expiry"
        ]
    },
    {
        category: "Bank Account Number",
        types: [],
        keywords: [
            "account-number", "bank-account",
            "bankaccount", "account-no"
        ]
    },
    {
        category: "IFSC Code",
        types: [],
        keywords: [
            "ifsc", "ifsc-code", "bank-ifsc"
        ]
    },
    {
        category: "UPI ID",
        types: [],
        keywords: [
            "upi", "upi-id", "vpa", "virtual-payment-address"
        ]
    },
    {
        category: "Financial Information",
        types: [],
        keywords: [
            "salary", "income", "annual-income",
            "tax-information", "investment-account"
        ]
    },

    {
        category: "Student ID",
        types: [],
        keywords: [
            "student-id", "studentid", "roll-number",
            "registration-number", "enrollment-number"
        ]
    },
    {
        category: "Employee ID",
        types: [],
        keywords: [
            "employee-id", "employeeid", "staff-id",
            "personnel-number"
        ]
    },
    {
        category: "Education Information",
        types: [],
        keywords: [
            "school-name", "college-name", "university",
            "institution", "degree", "course"
        ]
    },
    {
        category: "Employment Information",
        types: [],
        keywords: [
            "employer", "company-name", "job-title",
            "workplace", "occupation"
        ]
    },

    {
        category: "Medical Information",
        types: [],
        keywords: [
            "medical-record", "medical-history",
            "diagnosis", "condition", "medication",
            "prescription", "blood-group",
            "health-id", "abha"
        ]
    },

    {
        category: "Emergency Contact",
        types: [],
        keywords: [
            "emergency-contact", "emergency-phone",
            "next-of-kin"
        ]
    },
    {
        category: "Family Information",
        types: [],
        keywords: [
            "father-name", "mother-name",
            "guardian-name", "spouse-name"
        ]
    },

    {
        category: "Biometric Information",
        types: [],
        keywords: [
            "fingerprint", "face-id", "facial-recognition",
            "biometric", "voiceprint"
        ]
    },
    {
        category: "APAAR ID",
        types: [],
        keywords: [
            "apaar",
            "abc id",
            "academic bank of credits"
        ]
    }
];

// ------------------------------------------------------------------
// Checks used by the text rules below to throw away look-alike numbers.
// ------------------------------------------------------------------

// Verhoeff checksum: the last digit of every real Aadhaar number is a
// Verhoeff check digit, so random 12-digit numbers (order IDs, UPI
// reference numbers, tracking IDs) fail this ~90% of the time.
const VERHOEFF_D = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
    [2, 3, 4, 0, 1, 7, 8, 9, 5, 6], [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
    [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
    [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
    [8, 7, 6, 5, 9, 3, 2, 1, 0, 4], [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]
];
const VERHOEFF_P = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
    [5, 8, 0, 3, 7, 9, 6, 1, 4, 2], [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
    [9, 4, 5, 3, 1, 2, 7, 8, 6, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
    [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8]
];

function verhoeffValid(digits) {
    let c = 0;
    const reversed = digits.split("").reverse();
    for (let i = 0; i < reversed.length; i++) {
        c = VERHOEFF_D[c][VERHOEFF_P[i % 8][Number(reversed[i])]];
    }
    return c === 0;
}

// Luhn checksum: every real credit/debit card number passes it.
function luhnValid(digits) {
    let sum = 0;
    for (let i = 0; i < digits.length; i++) {
        let d = Number(digits[digits.length - 1 - i]);
        if (i % 2 === 1) {
            d *= 2;
            if (d > 9) d -= 9;
        }
        sum += d;
    }
    return sum % 10 === 0;
}

// Card numbers must also start with a real network prefix and have
// the right length for that network.
const CARD_NETWORKS = [
    { name: "Visa", prefix: /^4/, lengths: [13, 16, 19] },
    { name: "Mastercard", prefix: /^(5[1-5]|222[1-9]|22[3-9]\d|2[3-6]\d\d|27[01]\d|2720)/, lengths: [16] },
    { name: "Amex", prefix: /^3[47]/, lengths: [15] },
    { name: "RuPay", prefix: /^(60|65|81|82|508|353|356)/, lengths: [16] },
    { name: "Discover", prefix: /^(6011|64[4-9]|65)/, lengths: [16, 17, 18, 19] },
    { name: "Diners", prefix: /^(36|38|30[0-5])/, lengths: [14, 15, 16, 17, 18, 19] },
    { name: "JCB", prefix: /^35(2[89]|[3-8]\d)/, lengths: [16, 17, 18, 19] }
];

function cardNetworkValid(digits) {
    return CARD_NETWORKS.some(
        (n) => n.prefix.test(digits) && n.lengths.includes(digits.length)
    );
}

const onlyDigits = (value) => value.replace(/\D/g, "");

// Words that, right before a number, mean "this is some kind of ID or
// reference, not personal data".
const ID_CONTEXT = /\b(order|invoice|inv|ref|reference|txn|transaction|tracking|ticket|isbn|sku|seller|job|application|urn|utr|consumer|account\s*(?:no|number|id)|a\/c|customer\s*(?:id|no)|policy|registration|serial|version|gstin|bill|item|product|model)\b/;

// ctx (built in content.js) holds lower-cased text around the match:
//   before: text just before the match in the same block
//   label:  text of the previous sibling cell / <dt> / label element
//   header: text of the table column header, if the match is in a table
function nearText(ctx) {
    return `${ctx.before.slice(-30)} | ${ctx.label} | ${ctx.header}`;
}

globalThis.PII_CHECKS = { verhoeffValid, luhnValid, cardNetworkValid, onlyDigits };

// ------------------------------------------------------------------
// Text rules. Each rule has a regex to find candidates and an optional
// validate(value, ctx) that returns false to drop a candidate.
// ------------------------------------------------------------------
globalThis.TEXT_DETECTION_RULES = [

    {
        category: "Email Address",
        pattern: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi
    },

    {
        category: "UPI ID",
        // name@handle where handle is a known UPI provider (no ".com" etc.)
        pattern: /\b[a-zA-Z0-9._-]{2,256}@(?:ok(?:axis|sbi|hdfcbank|icici)|ybl|ibl|axl|paytm|upi|apl|yapl|icici|sbi|hdfcbank|axisbank|kotak|barodampay|aubank|idfcbank|indus|federal|rbl|pnb|boi|unionbank|jupiteraxis|fbl|waaxis|wahdfcbank|wasbi|waicici)\b(?![.@\w])/g
    },

    {
        category: "Indian Phone Number",
        // 9876543210, +91 9876543210, +91-98765-43210, 98765 43210, 09876543210
        pattern: /(?<![\w+])(?<!\d[\s-])(?:\+91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}(?![\w])(?![\s-]\d)/g,
        validate(value, ctx) {
            const near = nearText(ctx);
            if (/\b(phone|mobile|mob|tel|telephone|contact|call|whatsapp|reach|cell)\b/.test(near)) return true;
            return !ID_CONTEXT.test(near);
        }
    },

    {
        category: "Aadhaar ID",
        // 12 digits, optionally in groups of 4; not part of a longer number
        pattern: /(?<![\w-])(?<!\d[\s-])[2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4}(?![\w])(?![\s-]\d)/g,
        validate(value, ctx) {
            const digits = onlyDigits(value);
            if (digits.length !== 12 || !verhoeffValid(digits)) return false;
            const near = nearText(ctx);
            if (/\b(apaar|abc id)\b/.test(near)) return false;
            if (/\b(aadha?ar|uid|uidai)\b/.test(near)) return true;
            return !ID_CONTEXT.test(near);
        }
    },

    {
        category: "Health ID",
        // ABHA number: 14 digits written as 12-3456-7890-1234
        pattern: /(?<![\w-])\d{2}-\d{4}-\d{4}-\d{4}(?![\w-])/g
    },

    {
        category: "PAN ID",
        // AAAPA1234A. The 4th letter is the holder type (P = person, C = company, ...)
        pattern: /\b[A-Z]{3}[ABCFGHLJPT][A-Z]\d{4}[A-Z]\b/g
    },

    {
        category: "Indian PIN Code",
        // 6 digits (560038 or 560 038). First digit 1-8.
        pattern: /(?<![\w-])[1-8]\d{2}\s?\d{3}(?![\w-])/g,
        validate(value, ctx) {
            // Accept only with a PIN/postal keyword nearby, or when it ends an
            // address, e.g. "..., Bengaluru, Karnataka 560038".
            if (/\b(pin|pincode|pin code|postal|zip|zipcode)\b/.test(nearText(ctx))) return true;
            return /,\s*[a-z][a-z .]*[\s,-]*$/.test(ctx.before);
        }
    },

    {
        category: "IFSC Code",
        pattern: /\b[A-Z]{4}0[A-Z0-9]{6}\b/g
    },

    {
        category: "OTP",
        // a 4-8 digit code right after "OTP is" / "verification code:" etc.
        pattern: /(?<![\w-])\d{4,8}(?![\w-])/g,
        validate(value, ctx) {
            return /\b(otp|one[\s-]time[\s-]password|verification code)\b[^\d]{0,15}$/.test(ctx.before);
        }
    },

    {
        category: "Credit/Debit Card Number",
        pattern: /(?<![\w-])\d(?:[ -]?\d){12,18}(?![\w-])/g,
        validate(value, ctx) {
            const digits = onlyDigits(value);
            if (!luhnValid(digits) || !cardNetworkValid(digits)) return false;
            const near = nearText(ctx);
            if (/\b(card|visa|mastercard|rupay|amex|credit|debit)\b/.test(near)) return true;
            return !ID_CONTEXT.test(near);
        }
    },

    // ---- IDs that look like ordinary numbers/codes. These only count
    // ---- when the right label is right next to them.

    {
        category: "Bank Account Number",
        pattern: /(?<![\w-])\d{9,18}(?![\w-])/g,
        validate(value, ctx) {
            return /\b(account\s*(?:no|number)|a\/c|acct|bank account)\b/.test(nearText(ctx));
        }
    },

    {
        category: "APAAR ID",
        pattern: /(?<![\w-])\d{4}[\s-]?\d{4}[\s-]?\d{4}(?![\w-])/g,
        validate(value, ctx) {
            return /\b(apaar|abc id|academic bank of credits)\b/.test(nearText(ctx));
        }
    },

    {
        category: "Passport Number",
        // Indian passport: 1 letter + 7 digits
        pattern: /\b[A-Z][1-9]\d{6}\b/g,
        validate(value, ctx) {
            return /\bpassport\b/.test(nearText(ctx));
        }
    },

    {
        category: "Student ID",
        pattern: /\b(?=[A-Z0-9\/-]*\d)[A-Z0-9][A-Z0-9\/-]{3,19}\b/g,
        validate(value, ctx) {
            return /\b(roll\s*(?:no|number)|student\s*id|enrol?ment\s*(?:no|number))\b/.test(nearText(ctx));
        }
    },

    {
        category: "Employee ID",
        pattern: /\b(?=[A-Z0-9\/-]*\d)[A-Z0-9][A-Z0-9\/-]{3,19}\b/g,
        validate(value, ctx) {
            return /\b(employee\s*(?:id|no|code)|emp\s*id|staff\s*id)\b/.test(nearText(ctx));
        }
    }

];
