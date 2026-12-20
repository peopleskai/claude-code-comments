// Fixtures are written with plain ==text== anchors. inForm rewrites them to the CriticMarkup {==text==} form, leaving the
// user's own ==highlights== and CriticMarkup alone: only a == pair directly followed by a cc note is an anchor.
export const FORMS = /** @type {const} */ (['plain', 'critic']);
export const DELIMS = { plain: ['==', '=='], critic: ['{==', '==}'] };

/** @param {'plain'|'critic'} form @param {string} s */
export const inForm = (form, s) => (form === 'plain' ? s : s.replace(/==((?:(?!==)[^\n])+)==(?=\{>>cc-)/g, '{==$1==}'));
