# ZFS_LAS_WEB_USR: LAS users (role-based sign-in)

**Requested by:** the business, 2026-12-09 (`docs/ROLE-BASED-USERS.md`). LAS users sign in with their own
user id and password; every action is attributed to the user and their role.
**Owner:** ABAP team (or LAS via ADT). LAS reads and writes this table only through the OData V4 service
below, and **only from the backend**: the salt and hash never reach a browser.

| Object | Type | Purpose |
|---|---|---|
| ZFS_LAS_USER_ID, ZFS_LAS_PWD_SALT, ZFS_LAS_PWD_HASH, ZFS_LAS_USER_ROLE | Data elements | Custom types with field labels |
| ZFS_LAS_WEB_USR | Table | One row per LAS user |
| ZFS_R_LASUSERTP | CDS root | Interface view |
| ZFS_C_LASUSERTP | CDS projection | What the service exposes |
| ZFS_R_LASUSERTP / ZFS_C_LASUSERTP | Behavior definitions | Managed, external key (user_id) |
| ZBP_FS_LASUSERTP | Class | Log fields, checks (role, user id) |
| ZFS_SD_LASUSER | Service definition | Exposes `LasUser` |
| ZFS_SB_LASUSER_O4 | Service binding | OData V4 - Web API |

URL: `/sap/opu/odata4/sap/zfs_sb_lasuser_o4/srvd_a2x/sap/zfs_sd_lasuser/0001/`

## Status in DS4 (2026-12-09, transport DS4K907696, package ZFS_LAS_2026)

| Object | State |
|---|---|
| Data elements ZFS_LAS_USER_ID (CHAR 40), ZFS_LAS_PWD_SALT (CHAR 32), ZFS_LAS_PWD_HASH (CHAR 128), ZFS_LAS_USER_ROLE (CHAR 12) | Active |
| Table ZFS_LAS_WEB_USR | Active |
| CDS ZFS_R_LASUSERTP, ZFS_C_LASUSERTP | Active |
| Service definition ZFS_SD_LASUSER | Active |
| Behavior definitions ZFS_R_LASUSERTP, ZFS_C_LASUSERTP, class ZBP_FS_LASUSERTP | Active |
| Binding ZFS_SB_LASUSER_O4 (OData V4, Web API) | Active; published in /IWFND/V4_ADMIN (client 100 is a customizing client, where ADT may not publish) |
| Seed users ananya.ops, vikram.fin, rohan.it, priya.audits, system | Created by scripts/seed-users.mjs |

## 1. Table ZFS_LAS_WEB_USR (as built)

Standard data elements where one fits (AD_NAMTEXT, AD_SMTPADR, AD_DPRTMNT, AD_FNCTN, AD_TLNMBR, ERDAT/ERZET,
AEDAT/AEZET); custom ones otherwise. Client first, log fields at the end.

```abap
@EndUserText.label : 'LAS users (role-based sign-in)'
@AbapCatalog.enhancement.category : #NOT_EXTENSIBLE
@AbapCatalog.tableCategory : #TRANSPARENT
@AbapCatalog.deliveryClass : #A
@AbapCatalog.dataMaintenance : #RESTRICTED
define table zfs_las_web_usr {
  key client            : mandt not null;
  key user_id           : zfs_las_user_id not null;
  uname                 : ad_namtext;
  email_id              : ad_smtpadr;
  salt                  : zfs_las_pwd_salt;
  hash                  : zfs_las_pwd_hash;
  department            : ad_dprtmnt;
  designation           : ad_fnctn;
  role                  : zfs_las_user_role;
  phone_number          : ad_tlnmbr;
  active                : abap_boolean;
  failed_count          : zfs_las_fail_cnt;
  blocked               : abap_boolean;
  created_by            : zfs_las_user_id;
  created_date          : erdat;
  created_time          : erzet;
  changed_by            : zfs_las_user_id;
  changed_date          : aedat;
  changed_time          : aezet;
  local_last_changed_at : abp_locinst_lastchange_tstmpl;
}
```

`created_by` / `changed_by` are LAS user ids, sent by LAS. Dates and times are set by the BO (determination below).

### Sign-in lockout fields (2026-12-11, transport DS4K907696)

`failed_count` (data element ZFS_LAS_FAIL_CNT, INT1, "Failed sign-ins") counts wrong passwords in a row; `blocked`
(ABAP_BOOLEAN) is set at the fifth. Both are in the two CDS views and in the `setLogFields` trigger list. LAS
(`server/integrations/sap/login-lock.mjs`) warns at the third wrong password, blocks at the fifth, resets the count at a
right password, and only an administrator or superuser unblocks (Users & roles). Existing users start at 0 and not blocked.

## 2. CDS views (as built)

Both views select every table field under the same name. `ZFS_R_LASUSERTP` (root, `as select from zfs_las_web_usr`)
marks `local_last_changed_at` with `@Semantics.systemDateTime.localInstanceLastChangedAt: true`.
`ZFS_C_LASUSERTP` is a `provider contract transactional_query` projection with `@ObjectModel.semanticKey: [ 'user_id' ]`.

## 3. Behavior definitions (as built)

```abap
managed implementation in class zbp_fs_lasusertp unique;
strict ( 2 );

define behavior for ZFS_R_LASUSERTP alias LasUser
persistent table zfs_las_web_usr
lock master
authorization master ( instance )
etag master local_last_changed_at
{
  create;
  update;
  delete;

  field ( mandatory : create, readonly : update ) user_id;
  field ( mandatory ) uname, role, salt, hash;
  field ( readonly ) created_date, created_time, changed_date, changed_time, local_last_changed_at;

  // Triggered by business fields only: the dates and times it writes must not re-trigger it
  // ("on save { create; update; }" dumps with an endless determination loop).
  determination setLogFields on save { create; field uname, email_id, salt, hash, department, designation,
                                       role, phone_number, active, failed_count, blocked, changed_by; }
  validation checkRole on save { create; field role; }
  validation checkUserId on save { create; }
}
```

Projection (right-click ZFS_C_LASUSERTP > New Behavior Definition):

```abap
projection;
strict ( 2 );

define behavior for ZFS_C_LASUSERTP alias LasUser
use etag
{
  use create;
  use update;
  use delete;
}
```

## 4. Class ZBP_FS_LASUSERTP (local types; use the quick fix on the BDEF to generate it, then paste)

```abap
CLASS lhc_lasuser DEFINITION INHERITING FROM cl_abap_behavior_handler.
  PRIVATE SECTION.
    METHODS get_instance_authorizations FOR INSTANCE AUTHORIZATION
      IMPORTING keys REQUEST requested_authorizations FOR LasUser RESULT result.
    METHODS setlogfields FOR DETERMINE ON SAVE
      IMPORTING keys FOR LasUser~setLogFields.
    METHODS checkrole FOR VALIDATE ON SAVE
      IMPORTING keys FOR LasUser~checkRole.
    METHODS checkuserid FOR VALIDATE ON SAVE
      IMPORTING keys FOR LasUser~checkUserId.
ENDCLASS.

CLASS lhc_lasuser IMPLEMENTATION.
  METHOD get_instance_authorizations.
    " As the other LAS services: the technical user's authorizations decide.
  ENDMETHOD.

  " Created date/time once; changed date/time on every save.
  METHOD setlogfields.
    DATA(today) = cl_abap_context_info=>get_system_date( ).
    DATA(now)   = cl_abap_context_info=>get_system_time( ).
    READ ENTITIES OF zfs_r_lasusertp IN LOCAL MODE
      ENTITY LasUser FIELDS ( created_date created_time ) WITH CORRESPONDING #( keys ) RESULT DATA(users).
    MODIFY ENTITIES OF zfs_r_lasusertp IN LOCAL MODE
      ENTITY LasUser UPDATE FIELDS ( created_date created_time changed_date changed_time )
      WITH VALUE #( FOR u IN users ( %tky         = u-%tky
                                     created_date = COND #( WHEN u-created_date IS INITIAL THEN today ELSE u-created_date )
                                     created_time = COND #( WHEN u-created_date IS INITIAL THEN now ELSE u-created_time )
                                     changed_date = today
                                     changed_time = now ) ).
  ENDMETHOD.

  METHOD checkrole.
    READ ENTITIES OF zfs_r_lasusertp IN LOCAL MODE
      ENTITY LasUser FIELDS ( role ) WITH CORRESPONDING #( keys ) RESULT DATA(users).
    LOOP AT users INTO DATA(u)
      WHERE role <> 'maker' AND role <> 'checker' AND role <> 'checkerL2'
        AND role <> 'admin' AND role <> 'audit' AND role <> 'system'.
      APPEND VALUE #( %tky = u-%tky ) TO failed-lasuser.
      APPEND VALUE #( %tky = u-%tky
                      %msg = new_message_with_text( severity = if_abap_behv_message=>severity-error
                                                    text     = |Role { u-role } is not a LAS role| ) )
             TO reported-lasuser.
    ENDLOOP.
  ENDMETHOD.

  " Lower case letters, digits, dot, dash and underscore; 3 to 40 characters.
  METHOD checkuserid.
    READ ENTITIES OF zfs_r_lasusertp IN LOCAL MODE
      ENTITY LasUser FIELDS ( user_id ) WITH CORRESPONDING #( keys ) RESULT DATA(users).
    LOOP AT users INTO DATA(u).
      IF NOT matches( val = u-user_id regex = `[a-z0-9._-]{3,40}` ).
        APPEND VALUE #( %tky = u-%tky ) TO failed-lasuser.
        APPEND VALUE #( %tky = u-%tky
                        %msg = new_message_with_text( severity = if_abap_behv_message=>severity-error
                                                      text     = |User id { u-user_id } is not valid| ) )
               TO reported-lasuser.
      ENDIF.
    ENDLOOP.
  ENDMETHOD.
ENDCLASS.
```

## 5. Service

```abap
@EndUserText.label: 'LAS users'
define service ZFS_SD_LASUSER {
  expose ZFS_C_LASUSERTP as LasUser;
}
```

Binding **ZFS_SB_LASUSER_O4** (Eclipse: right-click ZFS_SD_LASUSER > New Service Binding), OData V4 - Web API,
transport DS4K907696. Activate, Publish.

## 6. How LAS calls it

- Sign-in: `GET .../LasUser('ananya.ops')`; LAS compares scrypt(password, salt) with hash, in constant time.
- Seed (scripts/seed-users.mjs) and the admin page: `POST .../LasUser`, `PATCH .../LasUser('<id>')` with
  `If-Match`, `DELETE .../LasUser('<id>')`.
