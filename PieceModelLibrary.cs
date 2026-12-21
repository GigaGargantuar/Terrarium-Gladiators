using System;
using System.Buffers.Binary;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using Microsoft.Xna.Framework;

namespace TerrariumGladiators;

internal readonly record struct PieceTriangle(Vector3 A, Vector3 B, Vector3 C);

internal sealed record PieceMesh(PieceTriangle[] Triangles, Vector3 MaterialColor, float MinimumY);

internal sealed class PieceModelLibrary
{
    private static readonly (string Name, PieceKind Kind)[] StandardPieces =
    [
        ("pawn", PieceKind.Pawn),
        ("knight", PieceKind.Knight),
        ("bishop", PieceKind.Bishop),
        ("rook", PieceKind.Rook),
        ("queen", PieceKind.Queen),
        ("king", PieceKind.King)
    ];

    private readonly Dictionary<(Side Side, PieceKind Kind), PieceMesh> _models;

    private PieceModelLibrary(Dictionary<(Side Side, PieceKind Kind), PieceMesh> models) => _models = models;

    public static PieceModelLibrary Load(string root)
    {
        var models = new Dictionary<(Side, PieceKind), PieceMesh>();
        foreach (var (folder, side) in new[] { ("white", Side.White), ("black", Side.Black) })
        foreach (var (name, kind) in StandardPieces)
            models.Add((side, kind), ReadGlb(Path.Combine(root, folder, name + ".glb")));

        return new PieceModelLibrary(models);
    }

    public bool TryGet(Side side, PieceKind kind, out PieceMesh mesh) => _models.TryGetValue((side, kind), out mesh!);

    private static PieceMesh ReadGlb(string path)
    {
        var bytes = File.ReadAllBytes(path);
        if (bytes.Length < 20 || ReadUInt32(bytes, 0) != 0x46546C67 || ReadUInt32(bytes, 4) != 2)
            throw new InvalidDataException($"The piece model '{path}' is not a GLB 2.0 file.");

        var totalLength = checked((int)ReadUInt32(bytes, 8));
        var jsonLength = checked((int)ReadUInt32(bytes, 12));
        if (totalLength > bytes.Length || jsonLength < 2 || 20 + jsonLength + 8 > totalLength ||
            ReadUInt32(bytes, 16) != 0x4E4F534A)
            throw new InvalidDataException($"The piece model '{path}' has invalid GLB chunks.");

        using var document = JsonDocument.Parse(bytes.AsMemory(20, jsonLength));
        var root = document.RootElement;
        var binaryHeader = 20 + jsonLength;
        var binaryLength = checked((int)ReadUInt32(bytes, binaryHeader));
        if (ReadUInt32(bytes, binaryHeader + 4) != 0x004E4942 || binaryHeader + 8 + binaryLength > totalLength)
            throw new InvalidDataException($"The piece model '{path}' has no valid binary chunk.");
        var binary = bytes.AsMemory(binaryHeader + 8, binaryLength);

        var accessors = root.GetProperty("accessors");
        var bufferViews = root.GetProperty("bufferViews");
        var meshes = root.GetProperty("meshes");
        var nodes = root.GetProperty("nodes");
        var triangles = new List<PieceTriangle>();
        Vector3 materialColor = Vector3.One;
        var minimumY = float.PositiveInfinity;

        void VisitNode(int nodeIndex, Matrix parent)
        {
            var node = nodes[nodeIndex];
            var world = ReadNodeTransform(node) * parent;
            if (node.TryGetProperty("mesh", out var meshIndexElement))
            {
                var mesh = meshes[meshIndexElement.GetInt32()];
                foreach (var primitive in mesh.GetProperty("primitives").EnumerateArray())
                {
                    if (!primitive.GetProperty("attributes").TryGetProperty("POSITION", out var positionAccessor))
                        throw new InvalidDataException($"A primitive in '{path}' has no positions.");

                    var positions = ReadPositions(accessors[positionAccessor.GetInt32()], bufferViews, binary);
                    var indices = primitive.TryGetProperty("indices", out var indexAccessor)
                        ? ReadIndices(accessors[indexAccessor.GetInt32()], bufferViews, binary)
                        : Enumerable.Range(0, positions.Length).ToArray();
                    if (indices.Length % 3 != 0)
                        throw new InvalidDataException($"A primitive in '{path}' is not a triangle list.");

                    if (primitive.TryGetProperty("material", out var materialIndex) &&
                        root.TryGetProperty("materials", out var materials) && materialIndex.GetInt32() < materials.GetArrayLength())
                    {
                        var material = materials[materialIndex.GetInt32()];
                        if (material.TryGetProperty("pbrMetallicRoughness", out var pbr) &&
                            pbr.TryGetProperty("baseColorFactor", out var factor) && factor.GetArrayLength() >= 3)
                            materialColor = new Vector3(factor[0].GetSingle(), factor[1].GetSingle(), factor[2].GetSingle());
                    }

                    for (var index = 0; index < indices.Length; index += 3)
                    {
                        var a = Vector3.Transform(positions[indices[index]], world);
                        var b = Vector3.Transform(positions[indices[index + 1]], world);
                        var c = Vector3.Transform(positions[indices[index + 2]], world);
                        minimumY = MathF.Min(minimumY, MathF.Min(a.Y, MathF.Min(b.Y, c.Y)));
                        triangles.Add(new PieceTriangle(a, b, c));
                    }
                }
            }

            if (node.TryGetProperty("children", out var children))
                foreach (var child in children.EnumerateArray()) VisitNode(child.GetInt32(), world);
        }

        var sceneIndex = root.TryGetProperty("scene", out var activeScene) ? activeScene.GetInt32() : 0;
        var scenes = root.GetProperty("scenes");
        if (scenes.GetArrayLength() == 0) throw new InvalidDataException($"The piece model '{path}' has no scene.");
        var scene = scenes[sceneIndex];
        foreach (var node in scene.GetProperty("nodes").EnumerateArray()) VisitNode(node.GetInt32(), Matrix.Identity);
        if (triangles.Count == 0) throw new InvalidDataException($"The piece model '{path}' contains no triangle geometry.");
        return new PieceMesh(triangles.ToArray(), materialColor, minimumY);
    }

    private static Matrix ReadNodeTransform(JsonElement node)
    {
        if (node.TryGetProperty("matrix", out var matrixValues))
        {
            var values = matrixValues.EnumerateArray().Select(value => value.GetSingle()).ToArray();
            if (values.Length != 16) throw new InvalidDataException("A GLB node matrix must contain sixteen values.");
            return new Matrix(
                values[0], values[1], values[2], values[3],
                values[4], values[5], values[6], values[7],
                values[8], values[9], values[10], values[11],
                values[12], values[13], values[14], values[15]);
        }

        var scale = ReadVector3(node, "scale", Vector3.One);
        var translation = ReadVector3(node, "translation", Vector3.Zero);
        var rotation = Quaternion.Identity;
        if (node.TryGetProperty("rotation", out var rotationValues))
        {
            var values = rotationValues.EnumerateArray().Select(value => value.GetSingle()).ToArray();
            if (values.Length != 4) throw new InvalidDataException("A GLB node rotation must contain four values.");
            rotation = new Quaternion(values[0], values[1], values[2], values[3]);
        }

        return Matrix.CreateScale(scale) * Matrix.CreateFromQuaternion(rotation) * Matrix.CreateTranslation(translation);
    }

    private static Vector3 ReadVector3(JsonElement element, string property, Vector3 fallback)
    {
        if (!element.TryGetProperty(property, out var values)) return fallback;
        var components = values.EnumerateArray().Select(value => value.GetSingle()).ToArray();
        return components.Length == 3 ? new Vector3(components[0], components[1], components[2]) : fallback;
    }

    private static Vector3[] ReadPositions(JsonElement accessor, JsonElement bufferViews, ReadOnlyMemory<byte> binary)
    {
        if (accessor.GetProperty("componentType").GetInt32() != 5126 || accessor.GetProperty("type").GetString() != "VEC3")
            throw new InvalidDataException("Piece model positions must use float VEC3 accessors.");
        var view = bufferViews[accessor.GetProperty("bufferView").GetInt32()];
        var start = view.TryGetProperty("byteOffset", out var viewOffset) ? viewOffset.GetInt32() : 0;
        start += accessor.TryGetProperty("byteOffset", out var accessorOffset) ? accessorOffset.GetInt32() : 0;
        var stride = view.TryGetProperty("byteStride", out var byteStride) ? byteStride.GetInt32() : 12;
        var result = new Vector3[accessor.GetProperty("count").GetInt32()];
        for (var i = 0; i < result.Length; i++)
        {
            var offset = start + i * stride;
            result[i] = new Vector3(ReadSingle(binary, offset), ReadSingle(binary, offset + 4), ReadSingle(binary, offset + 8));
        }
        return result;
    }

    private static int[] ReadIndices(JsonElement accessor, JsonElement bufferViews, ReadOnlyMemory<byte> binary)
    {
        if (accessor.GetProperty("type").GetString() != "SCALAR")
            throw new InvalidDataException("Piece model indices must use SCALAR accessors.");
        var componentType = accessor.GetProperty("componentType").GetInt32();
        var componentSize = componentType switch
        {
            5121 => 1,
            5123 => 2,
            5125 => 4,
            _ => throw new InvalidDataException("The piece model uses an unsupported index format.")
        };
        var view = bufferViews[accessor.GetProperty("bufferView").GetInt32()];
        var start = view.TryGetProperty("byteOffset", out var viewOffset) ? viewOffset.GetInt32() : 0;
        start += accessor.TryGetProperty("byteOffset", out var accessorOffset) ? accessorOffset.GetInt32() : 0;
        var stride = view.TryGetProperty("byteStride", out var byteStride) ? byteStride.GetInt32() : componentSize;
        var result = new int[accessor.GetProperty("count").GetInt32()];
        for (var i = 0; i < result.Length; i++)
        {
            var offset = start + i * stride;
            result[i] = componentType switch
            {
                5121 => binary.Span[offset],
                5123 => BinaryPrimitives.ReadUInt16LittleEndian(binary.Span[offset..]),
                5125 => checked((int)BinaryPrimitives.ReadUInt32LittleEndian(binary.Span[offset..])),
                _ => throw new InvalidDataException("The piece model uses an unsupported index format.")
            };
        }
        return result;
    }

    private static float ReadSingle(ReadOnlyMemory<byte> bytes, int offset) =>
        BinaryPrimitives.ReadSingleLittleEndian(bytes.Span[offset..]);

    private static uint ReadUInt32(byte[] bytes, int offset) =>
        BinaryPrimitives.ReadUInt32LittleEndian(bytes.AsSpan(offset, sizeof(uint)));
}
