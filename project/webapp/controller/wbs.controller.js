sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/model/json/JSONModel",
    "sap/ui/model/Filter",
    "sap/ui/model/FilterOperator",
    "sap/m/MessageToast",
    "sap/m/MessageBox"
], function (Controller, JSONModel, Filter, FilterOperator, MessageToast, MessageBox) {
    "use strict";

    return Controller.extend("project.controller.wbs", {

        /* =========================================================== */
        /* INIT                                                        */
        /* =========================================================== */

        onInit: function () {

            this._projectID   = null;
            this._companyCode = null;

            this._pageSize    = 100;
            this._currentSkip = 0;

            this.getView().setModel(new JSONModel({ headerTitle: "", WBS: [] }), "local");
            this.getView().setModel(new JSONModel({ editMode: false, changedRows: {} }), "ui");

            this._enableWireLogging(true);

            // Routing
            this.getOwnerComponent()
                .getRouter()
                .getRoute("wbs")
                .attachPatternMatched(this._onObjectMatched, this);
        },

        /* =========================================================== */
        /* ROUTING                                                     */
        /* =========================================================== */

        _onObjectMatched: function (oEvent) {
            const args = oEvent.getParameter("arguments");
            this._projectID   = args.ProjectID;
            this._companyCode = args.Bukrs || null;

            this.getView().getModel("local").setProperty("/headerTitle", this._projectID);

            this._resetPaging();
            this._loadWBSPage(this._projectID, this._companyCode, /*append*/ false);
        },

        _resetPaging: function () { this._currentSkip = 0; },

        /* =========================================================== */
        /* LOAD WBS  (paged + one retry on 504)                        */
        /* =========================================================== */

        _loadWBS: function (projectID, companyCode) {
            this._resetPaging();
            this._loadWBSPage(projectID, companyCode, /*append*/ false);
        },

        _loadWBSPage: function (projectID, companyCode, append) {
            const oLocal = this.getView().getModel("local");
            if (!append) { oLocal.setProperty("/WBS", []); }

            const oModel = this.getOwnerComponent().getModel();
            if (!oModel) return MessageBox.error("OData model not available. Check manifest.json configuration.");

            this.getView().setBusy(true);

            oModel.metadataLoaded().then(function () {
                const sKey = oModel.createKey("PiFProjectSet", { Bukrs: companyCode, Pspid: projectID });
                const sPath = `/${sKey}/PiFProjectWBSSet`;

                const MAX_RETRIES = 1, RETRY_DELAY_MS = 1200;

                const doRead = (attempt) => {
                    oModel.read(sPath, {
                        groupId: "$direct",
                        urlParameters: {
                            "$select":  "Bukrs,Pspid,Posid,Post1,Aktiv,Dprcollector",
                            "$orderby": "Posid",
                            "$top":     this._pageSize,
                            "$skip":    this._currentSkip,
                            "$format":  "json"
                        },
                        success: function (oData) {
                            const incoming = (oData && oData.results) ? oData.results.slice() : [];

                            incoming.forEach(function (row) {
                                row.WbsElement    = row.Posid;
                                row.Description   = row.Post1;
                                row.CapitalizDate = this._toDateObject(row.Aktiv);
                            }.bind(this));

                            if (incoming.length > 0) {
                                this._companyCode = incoming[0].Bukrs || this._companyCode;
                            }

                            const current = oLocal.getProperty("/WBS") || [];
                            const merged  = append || this._currentSkip > 0 ? current.concat(incoming) : incoming;
                            oLocal.setProperty("/WBS", merged);

                            if (incoming.length > 0) this._currentSkip += incoming.length;

                            this.getView().setBusy(false);
                        }.bind(this),
                        error: function (err) {
                            const { status, statusText, details } = this._extractBackendDetails(err);
                            if (String(status) === "504" && attempt < MAX_RETRIES) {
                                // retry once on timeout
                                setTimeout(() => doRead(attempt + 1), RETRY_DELAY_MS);
                                return;
                            }
                            this.getView().setBusy(false);
                            MessageBox.error(`Failed to load WBS\nHTTP ${status || ""} ${statusText || ""}\nPath: ${sPath}\n\n${details || "Gateway Timeout"}`);
                        }.bind(this)
                    });
                };
                doRead(0);
            }.bind(this)).catch(function (e) {
                this.getView().setBusy(false);
                MessageBox.error("Metadata issue: " + (e && e.message ? e.message : e));
            }.bind(this));
        },

        onLoadMoreWBS: function () {
            if (!this._projectID || !this._companyCode) return;
            this._loadWBSPage(this._projectID, this._companyCode, /*append*/ true);
        },

        /* =========================================================== */
        /* EDIT MODE                                                   */
        /* =========================================================== */

        onEdit: function () {
            this.getView().getModel("ui").setProperty("/editMode", true);
            MessageToast.show("Edit mode enabled.");
        },

        onCancel: function () {
            const uiModel = this.getView().getModel("ui");
            uiModel.setProperty("/editMode", false);
            uiModel.setProperty("/changedRows", {});
            this._loadWBS(this._projectID, this._companyCode);
            MessageToast.show("Changes canceled.");
        },

        onFieldChange: function (oEvent) {
            const oCtx = oEvent.getSource().getBindingContext("local");
            if (!oCtx) return;
            const row = oCtx.getObject();
            const key = row.WbsElement || row.Posid;
            const uiModel = this.getView().getModel("ui");
            const changed = uiModel.getProperty("/changedRows") || {};
            changed[key] = Object.assign({}, row);
            uiModel.setProperty("/changedRows", changed);
        },

        /* =========================================================== */
        /* SAVE (metadata‑aware)                                       */
        /* =========================================================== */

onSave: function () {
    const uiModel = this.getView().getModel("ui");
    const changed = uiModel.getProperty("/changedRows") || {};
    const keys = Object.keys(changed);
    if (keys.length === 0) return sap.m.MessageToast.show("No changes to save.");

    const oModel = this.getOwnerComponent().getModel();
    if (!oModel || typeof oModel.callFunction !== "function") {
        return sap.m.MessageBox.error("OData model not ready for function calls.");
    }

    this.getView().setBusy(true);

    oModel.metadataLoaded()
        .then(() => {
            const oMM = oModel.getMetaModel();
            if (!oMM || typeof oMM.loaded !== "function") {
                throw new Error("MetaModel not available on ODataModel.");
            }
            return oMM.loaded().then(() => oMM);
        })
        .then((oMM) => {

            let oFI;
            try {
                oFI = oMM.getODataFunctionImport("UpdateWBSFields");
            } catch (metaErr) {
                throw new Error("Failed to read Function Import from MetaModel: " + metaErr.message);
            }
            if (!oFI) {
                this.getView().setBusy(false);
                sap.m.MessageBox.error("Function Import 'UpdateWBSFields' not found in $metadata.");
                return;
            }

            const httpMethod = (oFI.httpMethod || oFI["m:HttpMethod"] || "POST").toUpperCase();
            const allowed    = new Set((oFI.parameter || []).map(p => p.name));

            let successCount = 0, errorCount = 0;
            const total = keys.length;

            const finalize = () => {
                if (successCount + errorCount === total) {
                    this._afterSave(successCount, errorCount);
                    this._resetPaging();
                    this._loadWBSPage(this._projectID, this._companyCode, /*append*/ false);
                    this.getView().setBusy(false);
                }
            };

            
keys.forEach((rowKey) => {
    const row = changed[rowKey];
    const sAktiv = this._formatDateForBackend(row?.CapitalizDate); 
    const dpr    = (row?.Dprcollector || "").trim();

    const params = {};

    if (allowed.has("CompanyCode")) params.CompanyCode = this._companyCode;
    if (allowed.has("ProjectID"))   params.ProjectID   = this._projectID;

   
    if (allowed.has("Posid")) {
        params.Posid = row?.Posid;
    } else {
        console.warn("Function Import 'UpdateWBSFields' has no 'Posid' parameter in $metadata. Please add it in SEGW.");
    }

    if (sAktiv && allowed.has("Aktiv")) {
        params.Aktiv = sAktiv;
    }

    if (dpr && allowed.has("Dprcollector")) {
        params.Dprcollector = dpr;
    }

    if (allowed.has("Posid") && !params.Posid) {
        console.warn("Skipping save for row (no Posid):", rowKey, row);
        errorCount++; finalize();
        return;
    }

    oModel.callFunction("/UpdateWBSFields", {
        method: httpMethod,
        groupId: "$direct",
        urlParameters: params,
        success: () => { successCount++; finalize(); },
        error:   (err) => {
            errorCount++;
            const { status, statusText, details } = this._extractBackendDetails(err);
            console.error(`UpdateWBSFields error (HTTP ${status || ""} ${statusText || ""})`,
                          { params, details, rowKey });
            finalize();

                    }
                });
            });
        })
        .catch((e) => {
            this.getView().setBusy(false);
            sap.m.MessageBox.error("Save failed (meta or setup): " + (e && e.message ? e.message : e));
        });
},

        _afterSave: function (successCount, errorCount) {
            if (errorCount === 0) MessageToast.show(`All changes saved (${successCount}).`);
            else MessageBox.warning(`${successCount} saved, ${errorCount} failed.`);
            const uiModel = this.getView().getModel("ui");
            uiModel.setProperty("/editMode", false);
            uiModel.setProperty("/changedRows", {});
        },

        /* =========================================================== */
        /* HELPERS                                                     */
        /* =========================================================== */

        _toDateObject: function (val) {
            try {
                if (!val) return null;
                if (val instanceof Date) return val;

                if (typeof val === "string") {

                    let m = /Date\((\d+)\)/.exec(val);
                    if (m) return new Date(parseInt(m[1], 10));

                    // YYYYMMDD
                    if (/^\d{8}$/.test(val)) {
                        const yyyy = +val.slice(0, 4),
                              mm   = +val.slice(4, 6) - 1,
                              dd   = +val.slice(6, 8);
                        return new Date(yyyy, mm, dd);
                    }
                    const parsed = new Date(val);
                    if (!isNaN(parsed.getTime())) return parsed;
                }
                if (typeof val === "number") return new Date(val);
            } catch (e) { }
            return null;
        },

        _formatDateForBackend: function (value) {
            try {
                if (!value) return null;
                const d = value instanceof Date ? value : this._toDateObject(value);
                if (!d || isNaN(d.getTime())) return null;
                return `/Date(${d.getTime()})/`;
            } catch (e) { return null; }
        },

        _extractBackendDetails: function (err) {
            let details = "";
            try {
                const j =
                    err?.responseJSON ||
                    (err?.response?.responseText && JSON.parse(err.response.responseText)) ||
                    (err?.responseText && JSON.parse(err.responseText));
                if (j?.error?.message) {
                    details = j.error.message.value || j.error.message;
                }
            } catch (e) {
                details = err?.response?.responseText || err?.responseText || err?.message || "";
            }
            const status     = err?.statusCode || err?.response?.statusCode || err?.status;
            const statusText = err?.statusText || err?.response?.statusText || "";
            return { status, statusText, details };
        },

        _enableWireLogging: function (enabled) {
            if (!enabled) return;
            const oModel = this.getOwnerComponent().getModel();
            if (!oModel || typeof oModel.attachRequestSent !== "function") return;

            try {
                oModel.attachRequestSent(function (e) {
                    const req = e.getParameter("request");
                    const url = req && (req.url || req.requestUri || "");
                    if (url && /UpdateWBSFields/i.test(url)) {
                        try {
                            const full = new URL(url, window.location.origin);
                            const qp = Object.fromEntries(full.searchParams.entries());
                    
                            console.info("[ODataModel] UpdateWBSFields URL:", full.toString(), "query:", qp);

                        } catch (ignore) {
                            console.info("[ODataModel] UpdateWBSFields request:", url);                         
                        }
                    }
                });
            } catch (e) { }
        }

    });
});