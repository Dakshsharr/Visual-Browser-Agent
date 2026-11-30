// Maps the category names used inside the extension (rule.js, context-rules.js)
// to the short labels used in the test pages (data-pii="...").
//
// If you add a new rule to the extension with a new category name,
// add it here too, otherwise the eval script will warn about it.

const DETECTOR_TO_LABEL = {
    // names
    "Full Name": "NAME",
    "Person Name": "NAME",
    "Family Information": "NAME",

    // contact
    "Email Address": "EMAIL",
    "Phone Number": "PHONE",
    "Indian Phone Number": "PHONE",
    "Emergency Contact": "PHONE",

    // login
    "Password": "PASSWORD",
    "Username": "USERNAME",
    "Security Answer": "SECURITY_ANSWER",

    // government IDs
    "Aadhaar ID": "AADHAAR",
    "PAN ID": "PAN",
    "Passport Number": "PASSPORT",
    "Voter ID": "VOTER_ID",
    "Driving Licence": "DRIVING_LICENCE",
    "Other Government ID": "GOV_ID",
    "APAAR ID": "APAAR",
    "Health ID": "HEALTH_ID",
    "OTP": "OTP",

    // personal details
    "Date of Birth": "DOB",
    "Gender": "GENDER",
    "Nationality": "NATIONALITY",
    "Marital Status": "MARITAL_STATUS",

    // address
    "Home Address": "ADDRESS",
    "Address": "ADDRESS",
    "Address Component": "ADDRESS",
    "PIN / ZIP Code": "PIN_CODE",
    "Indian PIN Code": "PIN_CODE",
    "Location": "LOCATION",

    // financial
    "Credit / Debit Card": "CARD",
    "Credit/Debit Card Number": "CARD",
    "Card CVV / CVC": "CVV",
    "Card Expiry Date": "CARD_EXPIRY",
    "Bank Account Number": "BANK_ACCOUNT",
    "IFSC Code": "IFSC",
    "UPI ID": "UPI",
    "Financial Information": "FINANCIAL",

    // education / work
    "Student ID": "STUDENT_ID",
    "Employee ID": "EMPLOYEE_ID",
    "Education Information": "EDUCATION",
    "Employment Information": "EMPLOYMENT",

    // health / biometric
    "Medical Information": "MEDICAL",
    "Biometric Information": "BIOMETRIC"
};

// Which predicted labels count as the "right category" for a labeled item.
// By default a label only accepts itself. A PIN code is also accepted as
// ADDRESS because the extension's "Address Component" rule labels PIN codes
// that way.
const ACCEPTED_PREDICTIONS = {
    PIN_CODE: ["PIN_CODE", "ADDRESS"],
    HEALTH_ID: ["HEALTH_ID", "MEDICAL"]
};

function toLabel(detectorCategory) {
    return DETECTOR_TO_LABEL[detectorCategory] || null;
}

function acceptedFor(label) {
    return ACCEPTED_PREDICTIONS[label] || [label];
}

module.exports = { DETECTOR_TO_LABEL, toLabel, acceptedFor };
