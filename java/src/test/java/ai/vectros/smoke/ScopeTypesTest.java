package ai.vectros.smoke;

import ai.vectros.core.ObjectMappers;
import ai.vectros.types.ChangedField;
import ai.vectros.types.PublicRecordResponse;
import ai.vectros.types.PublicViewCopyResponse;
import ai.vectros.types.RoleResponse;
import ai.vectros.types.ScopeClause;
import ai.vectros.types.ScopeRequest;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.util.List;
import java.util.Map;
import java.util.Optional;

import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.assertEquals;

/**
 * The SDK's types for owner limits and published fields carry what the API sends.
 *
 * A {@code data_scope} maps an owner dimension to a LIST of values, and null in that list admits rows with no owner in
 * that dimension ({@code Optional.empty()} here). A public record's fields hold any JSON value. These are generated
 * types, so a generator or spec change can narrow them silently.
 *
 * Needs no credentials and no network.
 */
class ScopeTypesTest {

    private static final ObjectMapper JSON = ObjectMappers.JSON_MAPPER;

    private static final Map<String, List<Optional<String>>> DATA_SCOPE =
        Map.of("scope:org", List.of(Optional.of("org_engineering"), Optional.empty()));

    private static final String CLAUSE =
        "{\"allowed_actions\":[\"records:r\"],\"data_scope\":{\"scope:org\":[\"org_engineering\",null]}}";

    private static final String FIELDS =
        "{\"title\":\"Open day\",\"seats\":40,\"free\":true,\"note\":null,\"tags\":[\"a\"],"
            + "\"location\":{\"lat\":51.5,\"lon\":-0.12},\"photos\":[{\"id\":\"m1\"}]}";

    private static JsonNode tree(String json) throws Exception {
        return JSON.readTree(json);
    }

    /** The value as the SDK would send it, read back as plain JSON. */
    private static JsonNode written(Object value) throws Exception {
        return JSON.readTree(JSON.writeValueAsString(value));
    }

    @Test
    void aRoleClauseWritesADataScopeWithANull() throws Exception {
        ScopeClause clause = ScopeClause.builder().allowedActions(List.of("records:r")).dataScope(DATA_SCOPE).build();
        assertEquals(tree(CLAUSE), written(clause));
    }

    @Test
    void aTokenScopeWritesADataScopeWithANull() throws Exception {
        ScopeRequest scope = ScopeRequest.builder().allowedActions(List.of("records:r")).dataScope(DATA_SCOPE).build();
        assertEquals(tree(CLAUSE).get("data_scope"), written(scope).get("dataScope"));
    }

    @Test
    void aRoleResponseReadsADataScopeBack() throws Exception {
        RoleResponse role = JSON.readValue("{\"scopes\":[" + CLAUSE + "]}", RoleResponse.class);
        assertEquals(tree("[" + CLAUSE + "]"), written(role.getScopes()));
    }

    @Test
    void publicFieldsHoldAnyJsonValue() throws Exception {
        PublicRecordResponse record =
            JSON.readValue("{\"publicId\":\"p\",\"fields\":" + FIELDS + "}", PublicRecordResponse.class);
        assertEquals(tree(FIELDS), written(record.getFields()));
        PublicViewCopyResponse copy =
            JSON.readValue("{\"recordId\":\"r\",\"published\":true,\"fields\":" + FIELDS + "}", PublicViewCopyResponse.class);
        assertEquals(tree(FIELDS), written(copy.getFields()));
    }

    @Test
    void aChangedFieldHoldsAnyJsonValue() throws Exception {
        String json = "{\"name\":\"status\",\"sourceVal\":\"ACTIVE\",\"targetVal\":3}";
        assertEquals(tree(json), written(JSON.readValue(json, ChangedField.class)));
    }
}
