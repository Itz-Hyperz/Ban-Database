async function deliverReport(client, channel, embed, buttons) {
    const match = /^Report ID: ([1-9][0-9]{0,9})$/.exec(embed.footer?.text || '');
    const id = match ? Number(match[1]) : null;
    if (!client.program || !id || id > 2147483647) return channel.send({ embeds: [embed], components: [buttons] });

    const review = client.program.settings.origin + '/program/report-review/' + id;
    const verification = new client.discord.MessageActionRow().addComponents(
        new client.discord.MessageButton().setStyle('LINK').setLabel('Check customer status').setURL(review + '#check-customer'),
        new client.discord.MessageButton().setStyle('LINK').setLabel('Authorized customer affiliations').setURL(review + '?affiliations=1#affiliations')
    );
    const message = await channel.send({ embeds: [embed], components: [buttons, verification] });
    // Report delivery succeeds independently of optional verification storage.
    Promise.resolve().then(() => client.program.checks.linkReport(id)).catch(() => {
        console.error('[PTD Program] Could not enable verification for a submitted report.');
    });
    return message;
}

module.exports = deliverReport;
