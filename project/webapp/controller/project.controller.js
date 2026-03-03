
sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/model/Filter",
    "sap/ui/model/FilterOperator",
    "sap/m/MessageToast",
    "sap/m/MessageBox"
], (Controller, Filter, FilterOperator, MessageToast, MessageBox) => {
    "use strict";

    const FORCE_NAV_ON_ERROR = true;


    return Controller.extend("project.controller.project", {
        onInit: function () {
            console.info("[projects.controller] (folder)");
        },

        _getSelectedContext: function () {
            var oTable = this.byId("projectsTable");
            var oItem = oTable && oTable.getSelectedItem && oTable.getSelectedItem();
            return oItem ? oItem.getBindingContext() : null;
        },

        _extractODataErrors: function (oError) {
            var messages = [];

            try {
                var headers = (oError && (oError.responseHeaders || oError.headers)) || {};
                var sapMsgHeader = headers["sap-message"] || headers["SAP-Message"] || headers["Sap-Message"];
                if (sapMsgHeader) {
                    var parsedHeader = JSON.parse(sapMsgHeader);
                    if (parsedHeader && parsedHeader.message) {
                        messages.push(parsedHeader.message);
                    }
                    if (parsedHeader && parsedHeader.details && parsedHeader.details.length) {
                        for (var i = 0; i < parsedHeader.details.length; i++) {
                            var d = parsedHeader.details[i];
                            if (d && d.message) {
                                messages.push(d.message);
                            }
                        }
                    }
                }
            } catch (e1) {
                // ignore
            }

            var responseText = (oError && (oError.responseText || (oError.response && oError.response.responseText))) || "";
            if (responseText) {
                try {
                    var json = JSON.parse(responseText);

                    if (Object.prototype.toString.call(json) === "[object Array]") {
                        for (var j = 0; j < json.length; j++) {
                            var entry = json[j];
                            if (entry && entry.message) {
                                messages.push(entry.message);
                            }
                        }
                    }

                    if (json && json.error && json.error.message) {
                        var std = json.error.message.value || json.error.message;
                        if (std) {
                            messages.push(std);
                        }
                    }
                } catch (e2) {
                    if (responseText.indexOf("<message") >= 0) {
                        var m = responseText.match(/<message[^>]*>([\s\S]*?)<\/message>/i);
                        if (m && m[1]) {
                            messages.push(m[1].trim());
                        }
                    }
                }
            }

            if (!messages.length) {
                messages.push("Unknown backend error");
            }

            var seen = {};
            var uniq = [];
            for (var k = 0; k < messages.length; k++) {
                var msg = messages[k];
                if (!seen[msg]) {
                    seen[msg] = true;
                    uniq.push(msg);
                }
            }
            return uniq;
        },

        _selectPrimaryMessage: function (messages) {
            if (!messages || !messages.length) {
                return "Unknown backend error";
            }

            var priorityKeywords = [
                /failed to create .*folder/i,
                /folder/i,
                /content server/i,
                /authorization/i,
                /permission/i,
                /not reachable/i,
                /timeout/i
            ];
            for (var i = 0; i < messages.length; i++) {
                var m = messages[i];
                if (typeof m === "string") {
                    for (var p = 0; p < priorityKeywords.length; p++) {
                        if (priorityKeywords[p].test(m)) {
                            return m; 
                        }
                    }
                }
            }

            var genericRe = /^Project\s+.+\s+not accepted\.?$/i;
            for (var g = 0; g < messages.length; g++) {
                var candidate = messages[g];
                if (typeof candidate === "string" && !genericRe.test(candidate.trim())) {
                    return candidate;
                }
            }

            return messages[0];
        },

        onFilterLiveChange: function () {
            this._applyFilters(false);
        },

        onApplyFilters: function () {
            this._applyFilters(true);
        },

        onClearFilters: function () {
            this.byId("inpPspid").setValue("");
            this.byId("inpMngr").setValue("");

            var oBinding = this.byId("projectsTable").getBinding("items");
            if (oBinding) {
                oBinding.filter([]);
            }
        },

        _applyFilters: function (showToast) {
            var sPspid = this.byId("inpPspid").getValue();
            var sMngr = this.byId("inpMngr").getValue();
            var aFilters = [];

            if (sPspid) {
                aFilters.push(new Filter("Pspid", FilterOperator.Contains, sPspid));
            }
            if (sMngr) {
                aFilters.push(new Filter("MngrName", FilterOperator.Contains, sMngr));
            }

            var oBinding = this.byId("projectsTable").getBinding("items");
            if (oBinding) {
                oBinding.filter(aFilters);
            }

            if (showToast) {
                MessageToast.show("Filters applied");
            }
        },

        onAccept: function () {
            var oCtx = this._getSelectedContext();
            if (!oCtx) {
                MessageToast.show("Please select a project first.");
                return;
            }

            var oRow = oCtx.getObject();
            var sPspid = oRow.Pspid;
            var sBukrs = oRow.Bukrs;
            var oModel = this.getOwnerComponent().getModel();

            var that = this;
            this.getView().setBusy(true);

            Promise.resolve().then(function () {
                oModel.callFunction("/AcceptProject", {
                    method: "POST",
                    urlParameters: {
                        ProjectID: sPspid,
                        CompanyCode: sBukrs
                    },
                    success: function () {
                        that.getView().setBusy(false);
                        MessageToast.show("Project accepted");
                        that.getOwnerComponent().getRouter().navTo("wbs", { ProjectID: sPspid, Bukrs: sBukrs });
                    },
                    error: function (oError) {  
                        var msgs = that._extractODataErrors(oError);
                        var primary = that._selectPrimaryMessage(msgs);

                        console.log("[AcceptProject] messages:", msgs);
                        console.log("[AcceptProject] primary selected:", primary);

                        
                    if (FORCE_NAV_ON_ERROR) {
                    MessageBox.error(primary, {
                        title: "Project not accepted",
                        details: msgs.length > 1 ? msgs.join("\n") : undefined,
                        contentWidth: "550px",
                        onClose: function () {
                            that.getView().setBusy(false);
                            MessageToast.show("Proceeding to WBS… (acceptance not confirmed)");
                            that.getOwnerComponent().getRouter().navTo("wbs", { ProjectID: sPspid, Bukrs: sBukrs });
                        }
                    });
                } else {
                        MessageBox.error(primary, {
                            title: "Project not accepted",
                            details: msgs.length > 1 ? msgs.join("\n") : undefined,
                            contentWidth: "550px",
                            onClose: function () {
                                that.getView().setBusy(false);
                            }
                        });
                    }
                }
                });
            }).catch(function (e) {
                that.getView().setBusy(false);
                MessageBox.error("Unexpected error while accepting the project.", {
                    details: e && e.message ? e.message : String(e)
                });
            });
        },

        onUpdateFinished: function () {}
    });
});
