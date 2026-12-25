"""
test_scope_types.py -- the SDK's types for owner limits and published fields carry what the API sends.

A `data_scope` maps an owner dimension to a LIST of values, and `None` in that list admits rows with
no owner in that dimension. A public record's fields hold any JSON value. These are generated types,
so a generator or spec change can narrow them silently: building the request, or reading the
response, then raises before the API is ever involved.

Offline: no credentials and no network.
"""
from __future__ import annotations

import json

import pytest
from vectros import types as T
from vectros.core.jsonable_encoder import jsonable_encoder

DATA_SCOPE = {"scope:org": ["org_engineering", None]}

FIELDS = {
    "title": "Open day", "seats": 40, "free": True, "note": None, "tags": ["a"],
    "location": {"lat": 51.5, "lon": -0.12}, "photos": [{"id": "m1"}],
}


def test_a_role_clause_takes_a_data_scope_with_a_null_and_serializes_it():
    clause = T.ScopeClause(allowed_actions=["records:r"], data_scope=DATA_SCOPE)
    assert clause.data_scope == DATA_SCOPE
    assert json.loads(json.dumps(jsonable_encoder(clause)))["data_scope"] == DATA_SCOPE


def test_a_token_scope_takes_a_data_scope_with_a_null():
    scope = T.ScopeRequest(allowed_actions=["records:r"], data_scope=DATA_SCOPE)
    assert scope.data_scope == DATA_SCOPE


def test_a_role_response_reads_a_data_scope_back():
    role = T.RoleResponse.model_validate({"scopes": [{"allowed_actions": ["records:r"], "data_scope": DATA_SCOPE}]})
    assert role.scopes[0].data_scope == DATA_SCOPE


def test_public_fields_hold_any_json_value():
    assert T.PublicRecordResponse.model_validate({"publicId": "p", "type": "event", "fields": FIELDS}).fields == FIELDS
    assert T.PublicViewCopyResponse.model_validate({"recordId": "r", "published": True, "fields": FIELDS}).fields == FIELDS


@pytest.mark.parametrize("value", ["ACTIVE", 3, True, ["a"], {"a": 1}])
def test_a_changed_field_holds_any_json_value(value):
    changed = T.ChangedField.model_validate({"name": "status", "sourceVal": value, "targetVal": value})
    assert changed.source_val == value
    assert changed.target_val == value
