export async function sendInBatches(campaign, addresses, smtp, size) {
  let sent = 0;
  for (let at = 0; at < addresses.length; at += size) {
    const batch = addresses.slice(at, at + size);
    await smtp.send({ to: batch, subject: campaign.subject, body: campaign.body });
    sent += batch.length;
  }
  return { campaign: campaign.id, sent };
}
