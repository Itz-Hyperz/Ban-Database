const { showSubmission } = require('../../components/submissions');
exports.run = (client, db, interaction) => showSubmission(db, interaction, 'appeal');
exports.info = { name: 'appeal', description: 'Submit a appeal to the database.' };
