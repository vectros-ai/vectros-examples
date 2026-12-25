package ai.vectros.smoke;

import ai.vectros.VectrosApiClient;
import ai.vectros.resources.scripts.requests.GetLatestScriptRequest;
import ai.vectros.resources.scripts.requests.ListScriptsRequest;
import ai.vectros.types.ScriptPage;
import ai.vectros.types.ScriptRequest;
import ai.vectros.types.ScriptResponse;

import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

/**
 * The newest version of a script, and the list of its versions, each read into its own type: one
 * script version, and a page of them.
 */
class ScriptsSmokeTest {

    @Test
    void newestVersionIsAScript_andTheListIsAPage() {
        VectrosApiClient client = Smoke.live();
        String name = Smoke.slug("java-script-").replace('-', '_');
        List<String> ids = new ArrayList<>();
        try {
            for (String source : List.of("({ v: 1 });", "({ v: 2 });")) {
                ids.add(client.scripts().createScript(ScriptRequest.builder().name(name).source(source).build())
                    .getId().orElseThrow());
            }

            ScriptResponse latest = client.scripts().getLatestScript(
                GetLatestScriptRequest.builder().name(name).includeSource(true).build());
            assertEquals(ids.get(1), latest.getId().orElseThrow());
            assertEquals(name, latest.getName().orElseThrow());
            assertEquals(2, latest.getScriptVersion().orElseThrow().intValue());
            assertEquals("({ v: 2 });", latest.getSource().orElseThrow());

            ScriptPage page = client.scripts().listScripts(ListScriptsRequest.builder().name(name).build());
            // Only the shape: a version pushed a moment ago can be missing from the list for a short time.
            for (ScriptResponse row : page.getData().orElseThrow()) assertEquals(name, row.getName().orElseThrow());

            Smoke.expectStatus(() -> client.scripts().getLatestScript(
                GetLatestScriptRequest.builder().name(name + "_missing").build()), 404);
        } finally {
            for (String id : ids) {
                try {
                    client.scripts().deleteScript(id);
                } catch (RuntimeException e) {
                    System.out.println("[cleanup] delete script " + id + " failed: " + e);
                }
            }
        }
    }
}
