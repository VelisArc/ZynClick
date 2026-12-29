# Inventory domain targeting

Advertisers can edit campaign rules from Delivery insights or use
`GET` and `PUT /api/campaigns/:id/inventory-domain-policy`. The PUT body contains
`allow` and `block` arrays of domain names, each limited to 200 entries. Names
are normalized to ASCII and matched on DNS label boundaries, including
subdomains. Block rules take precedence. An empty allow list permits all
registered domains except blocked ones. Two empty lists clear the policy.

Rules use the publisher's registered domain for both web and app inventory.
The serving path reads current rules from the database for preliminarily
eligible campaigns, in bounded batches. A database read failure prevents
delivery. Invalid stored rules also prevent delivery for that campaign.
Creative variant packs inherit the source rules.

Deploy the D1 migration `0009_inventory_domain_policy.sql` or apply
`deploy/postgres/0006_inventory_domain_policy.sql` before starting updated
application instances. Back up the database and check for existing columns
before applying PostgreSQL SQL. Database reads for policy enforcement add
serving-path load. Size capacity against the number of eligible campaigns and
request rate before rollout.
