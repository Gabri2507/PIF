/*global QUnit*/

sap.ui.define([
	"project/controller/project.controller"
], function (Controller) {
	"use strict";

	QUnit.module("project Controller");

	QUnit.test("I should test the project controller", function (assert) {
		var oAppController = new Controller();
		oAppController.onInit();
		assert.ok(oAppController);
	});

});
