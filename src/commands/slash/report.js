const { showSubmission } = require('../../components/submissions');
exports.run = (client, db, interaction) => showSubmission(db, interaction, 'report');
exports.info = { name: 'report', description: 'Submit a report to the database.' };
