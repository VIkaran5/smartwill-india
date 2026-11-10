const fs = require('fs');
const filePath = 'c:/Users/dasar/OneDrive/Documents/New folder/smartwill-wp43-baseline/api/evaluate-legal.js';
let content = fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');

const target = `        jurisdiction: {
          status: jurisdiction.status,
          statutoryClause: jurisdiction.statutoryClause,
          applicableAct: jurisdiction.applicableAct,
          canGenerateWill: jurisdiction.canGenerateWill
        },
        personalLaw: {
          regime: personalLaw.regime,
          governingAct: personalLaw.governingAct,
          requiresLegalReview: Boolean(personalLaw.requiresLegalReview)
        },`;

const replacement = `        jurisdiction: {
          status: jurisdiction.status || null,
          statutoryClause: jurisdiction.statutoryClause || null,
          applicableAct: jurisdiction.applicableAct || null,
          canGenerateWill: Boolean(jurisdiction.canGenerateWill)
        },
        personalLaw: {
          regime: personalLaw.regime || null,
          governingAct: personalLaw.governingAct || null,
          requiresLegalReview: Boolean(personalLaw.requiresLegalReview)
        },`;

if (!content.includes(target)) {
  console.error('Target not found in evaluate-legal.js!');
  process.exit(1);
}

content = content.replace(target, replacement);
fs.writeFileSync(filePath, content, 'utf8');
console.log('Successfully updated jurisdiction and personalLaw null normalization in evaluate-legal.js!');
