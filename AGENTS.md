# Architecture

All data storage, caching, file storage must be done on SAP.

For data storage and caching tables must be created on SAP. For file storage, both temporary and permanent SAP's DMS must be used(track via SAP Tables).

Do not cache/store data in any other forms of storage, be it files, sqlite style databases, or any remote database technologies.


# SAP Building Conventions

When creating tables in SAP:
1. When creating fields, first preference is to always try to find the perfect match from a standard/custom existing data element, which has the same type constraints as required for the field, else create a custom data element with correct data type and lengths, and add human readable field labels to the data element.
2. Each table must have the client field(mandt) as the first field.
3. Each table must have log fields towards the end. Log fields include: Created by, Created date, Created Time, Changed by, Changed Date and Changed Time.



# Agents

Only use subagents if explicitly instructed by the user for the task. Do not auto spawn agents. Additionally when spawning subagents, confirm with the user on what model and reasoning level to use for the subagents.

While conversing with the user in chat:
1. Do not embed questions in pargraphs, always create the questionairre towards the end in your form input with recommended choices, along with an "Others" option for custom answers.
2. Always highlight key decisions being made towards the end.
3. All chat output must primarily include: key decisions being made, the shape chosen, the files changed, and anything awaiting on the user e.g. questions that require user's input (in the Question & Answer format) or any list of actions that I need to take



<!-- handwritten by Rakshit Shetty to smarter Agents :) -->
