# Architecture

All data storage, caching, file storage must be done on SAP.

For data storage and caching tables must be created on SAP. For file storage, both temporary and permanent SAP's DMS must be used(track via SAP Tables).

Do not cache/store data in any other forms of storage, be it files, sqlite style databases, or any remote database technologies.
