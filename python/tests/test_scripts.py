"""
test_scripts.py -- the newest version of a script, and the list of its versions, each read
into its own type: one script version, and a page of them. The Python-language analogue of
the same check in scripts-triggers.spec.ts.
"""
from __future__ import annotations

import pytest

import support


def test_newest_version_is_a_script_and_the_list_is_a_page(client):
    name = support.unique_tag().replace("-", "_")
    ids: list[str] = []
    try:
        for source in ("({ v: 1 });", "({ v: 2 });"):
            ids.append(client.scripts.create_script(name=name, source=source).id)

        latest = client.scripts.get_latest_script(name=name, include_source=True)
        assert latest.id == ids[1]
        assert latest.name == name
        assert latest.script_version == 2
        assert latest.source == "({ v: 2 });"

        page = client.scripts.list_scripts(name=name)
        # Only the shape: a version pushed a moment ago can be missing from the list for a short time.
        assert isinstance(page.data, list)
        assert all(script.name == name for script in page.data)

        with pytest.raises(Exception) as err:
            client.scripts.get_latest_script(name=f"{name}_missing")
        assert support.status_of(err.value) == 404
    finally:
        for script_id in ids:
            support.try_cleanup(f"delete script {script_id}", lambda i=script_id: client.scripts.delete_script(i))
